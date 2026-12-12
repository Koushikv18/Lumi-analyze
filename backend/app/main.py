"""FastAPI application entry point for Lumi-Analyze."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
import shutil
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, File, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .analytics_events import build_event_insights
from .analytics_overview import build_overview
from .config import MAX_UPLOAD_BYTES, UPLOAD_ROOT
from .explorer import AggFunc, FilterOp, query_table_explorer
from .ingestion import ingest_file
from .pdf_report import generate_pdf_report
from .schema_detector import infer_schema_and_relationships
from .security import (
    detect_file_type_label,
    sanitize_filename,
    save_upload_limited,
    validate_extension,
    validate_magic_bytes,
)
from .session_store import SessionState, session_store


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Clean any stale uploads on startup
    if UPLOAD_ROOT.exists():
        shutil.rmtree(UPLOAD_ROOT, ignore_errors=True)
    UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
    try:
        yield
    finally:
        session_store.clear_all()


app = FastAPI(
    title="Lumi-Analyze API",
    version="0.1.0",
    description="Local-first analytics for event registrations and arbitrary tabular databases.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok", "max_upload_mb": MAX_UPLOAD_BYTES // (1024 * 1024)}


@app.post("/api/upload")
async def upload_database(file: UploadFile = File(...)) -> dict:
    safe_name = sanitize_filename(file.filename)
    ext = validate_extension(safe_name)
    _, format_label = detect_file_type_label(ext)

    session_id, session_dir = session_store.create_session_dir()
    dest_path = session_dir / safe_name

    try:
        size_bytes = await save_upload_limited(file, dest_path)
        validate_magic_bytes(dest_path, ext)
        duck_conn, dfs, metas = ingest_file(dest_path, ext, safe_name)
    except HTTPException:
        shutil.rmtree(session_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(session_dir, ignore_errors=True)
        raise HTTPException(
            status_code=400,
            detail=f"Failed to process '{safe_name}': {exc}",
        ) from exc

    state = SessionState(
        session_id=session_id,
        filename=safe_name,
        file_format=format_label,
        file_size_bytes=size_bytes,
        upload_dir=session_dir,
        duck_conn=duck_conn,
        dataframes=dfs,
        tables=metas,
    )
    session_store.put(state)

    return {
        "session_id": session_id,
        "filename": safe_name,
        "format": format_label,
        "file_size_bytes": size_bytes,
        "table_count": len(metas),
        "total_rows": sum(m.row_count for m in metas),
        "tables": [
            {
                "name": m.name,
                "sql_name": m.sql_name,
                "row_count": m.row_count,
                "column_count": m.column_count,
                "columns": m.columns,
                "blank_rows_removed": m.blank_rows_removed,
                "header_row_index": m.header_row_index,
                "banner_summary": m.banner_summary,
            }
            for m in metas
        ],
    }


@app.get("/api/sessions/{session_id}")
def get_session_info(session_id: str) -> dict:
    state = session_store.get(session_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Session not found or expired.")
    return {
        "session_id": state.session_id,
        "filename": state.filename,
        "format": state.file_format,
        "file_size_bytes": state.file_size_bytes,
        "table_count": len(state.tables),
        "total_rows": sum(m.row_count for m in state.tables),
        "tables": [
            {
                "name": m.name,
                "sql_name": m.sql_name,
                "row_count": m.row_count,
                "column_count": m.column_count,
                "columns": m.columns,
                "blank_rows_removed": m.blank_rows_removed,
                "header_row_index": m.header_row_index,
                "banner_summary": m.banner_summary,
            }
            for m in state.tables
        ],
    }


@app.delete("/api/sessions/{session_id}")
def end_session(session_id: str) -> dict:
    deleted = session_store.delete(session_id)
    return {"deleted": deleted, "session_id": session_id}


@app.post("/api/sessions/{session_id}/end")
def end_session_beacon(session_id: str) -> dict:
    deleted = session_store.delete(session_id)
    return {"deleted": deleted, "session_id": session_id}


def _get_session_or_404(session_id: str) -> SessionState:
    state = session_store.get(session_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Session not found or expired.")
    return state


def get_resolved_schema(state: SessionState) -> Dict[str, Any]:
    if state.cached_schema is None:
        state.cached_schema = infer_schema_and_relationships(
            state.dataframes, state.schema_override
        )
    return state.cached_schema


class ColumnOverridePayload(BaseModel):
    table: str
    column: str
    type: Optional[Literal["id", "date", "category", "number", "text", "personal_data"]] = None
    mask_by_default: Optional[bool] = None
    semantic_role: Optional[str] = None


class CustomRelationshipPayload(BaseModel):
    from_table: str
    from_column: str
    to_table: str
    to_column: str
    type: Literal["foreign_key", "shared_entity"] = "foreign_key"


class SchemaUpdatePayload(BaseModel):
    column_updates: List[ColumnOverridePayload] = Field(default_factory=list)
    rollup_overrides: Dict[str, bool] = Field(default_factory=dict)
    ignored_relationships: Optional[List[str]] = None
    add_relationship: Optional[CustomRelationshipPayload] = None
    reset_overrides: bool = False


@app.get("/api/sessions/{session_id}/schema")
def get_schema(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    return get_resolved_schema(state)


@app.put("/api/sessions/{session_id}/schema")
def update_schema(session_id: str, payload: SchemaUpdatePayload) -> dict:
    state = _get_session_or_404(session_id)

    if payload.reset_overrides:
        state.schema_override = {}
        state.cached_schema = None
        return get_resolved_schema(state)

    override = state.schema_override
    cols_ov = override.setdefault("columns", {})
    for upd in payload.column_updates:
        if upd.table not in state.dataframes:
            raise HTTPException(status_code=400, detail=f"Unknown table '{upd.table}'.")
        if upd.column not in state.dataframes[upd.table].columns:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown column '{upd.column}' in table '{upd.table}'.",
            )
        t_ov = cols_ov.setdefault(upd.table, {})
        entry = t_ov.setdefault(upd.column, {})
        if upd.type is not None:
            entry["type"] = upd.type
        if upd.mask_by_default is not None:
            entry["mask_by_default"] = upd.mask_by_default
        if upd.semantic_role is not None:
            entry["semantic_role"] = upd.semantic_role

    if payload.rollup_overrides:
        r_ov = override.setdefault("rollup_tables", {})
        for tname, exclude_flag in payload.rollup_overrides.items():
            if tname in state.dataframes:
                r_ov[tname] = exclude_flag

    if payload.ignored_relationships is not None:
        override["ignored_relationships"] = list(payload.ignored_relationships)

    if payload.add_relationship is not None:
        rel = payload.add_relationship
        for tbl, col in [(rel.from_table, rel.from_column), (rel.to_table, rel.to_column)]:
            if tbl not in state.dataframes or col not in state.dataframes[tbl].columns:
                raise HTTPException(status_code=400, detail=f"Invalid table/column '{tbl}.{col}'.")
        c_rels = override.setdefault("custom_relationships", [])
        c_rels.append(
            {
                "id": f"custom::{rel.from_table}.{rel.from_column}->{rel.to_table}.{rel.to_column}",
                "type": rel.type,
                "from_table": rel.from_table,
                "from_column": rel.from_column,
                "to_table": rel.to_table,
                "to_column": rel.to_column,
            }
        )

    state.cached_schema = None
    return get_resolved_schema(state)


@app.get("/api/sessions/{session_id}/overview")
def get_overview(session_id: str, table: Optional[str] = None) -> dict:
    state = _get_session_or_404(session_id)
    if table is not None and table not in state.dataframes:
        raise HTTPException(status_code=404, detail=f"Table '{table}' not found.")
    schema = get_resolved_schema(state)
    return build_overview(
        duck_conn=state.duck_conn,
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
        selected_table=table,
    )


@app.get("/api/sessions/{session_id}/event-insights")
def get_event_insights(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    schema = get_resolved_schema(state)
    return build_event_insights(
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
    )


class ExplorerFilterPayload(BaseModel):
    column: str
    op: FilterOp = "contains"
    value: str = ""


class ExplorerRequestPayload(BaseModel):
    table: str
    search: Optional[str] = None
    filters: List[ExplorerFilterPayload] = Field(default_factory=list)
    sort_by: Optional[str] = None
    sort_dir: Literal["asc", "desc"] = "asc"
    group_by: Optional[str] = None
    agg_column: Optional[str] = None
    agg_func: AggFunc = "count"
    page: int = 1
    page_size: int = 25
    mask_pii: bool = True


@app.post("/api/sessions/{session_id}/explore")
def explore_table(session_id: str, payload: ExplorerRequestPayload) -> dict:
    state = _get_session_or_404(session_id)
    meta = next((m for m in state.tables if m.name == payload.table), None)
    if meta is None:
        raise HTTPException(status_code=404, detail=f"Table '{payload.table}' not found.")
    schema = get_resolved_schema(state)
    return query_table_explorer(
        duck_conn=state.duck_conn,
        meta=meta,
        df_columns=list(state.dataframes[meta.name].columns),
        schema_cols=schema["tables"].get(meta.name, []),
        search=payload.search,
        filters=[f.model_dump() for f in payload.filters],
        sort_by=payload.sort_by,
        sort_dir=payload.sort_dir,
        group_by=payload.group_by,
        agg_column=payload.agg_column,
        agg_func=payload.agg_func,
        page=payload.page,
        page_size=payload.page_size,
        mask_pii=payload.mask_pii,
    )


@app.get("/api/sessions/{session_id}/export/pdf")
def export_pdf_report(session_id: str) -> Response:
    state = _get_session_or_404(session_id)
    schema = get_resolved_schema(state)
    overview = build_overview(
        duck_conn=state.duck_conn,
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
    )
    event_insights = build_event_insights(
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
    )
    pdf_bytes = generate_pdf_report(
        filename=state.filename,
        file_format=state.file_format,
        schema=schema,
        overview=overview,
        event_insights=event_insights,
    )
    safe_stem = Path(state.filename).stem or "lumi_report"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_stem}_report.pdf"'},
    )

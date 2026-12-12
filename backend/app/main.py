"""FastAPI application entry point for Lumi-Analyze."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
import shutil
from typing import Any, Dict, List, Literal, Optional

from fastapi import FastAPI, File, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .aliases import collect_college_counts, suggest_college_aliases
from .analytics_events import build_event_insights
from .analytics_overview import build_overview
from .config import MAX_UPLOAD_BYTES, UPLOAD_ROOT
from .explorer import AggFunc, FilterOp, query_table_explorer
from .ingestion import CsvOptions, ingest_file
from .org_resolver import (
    DEFAULT_ALIASES_PATH,
    apply_review_decision,
    extract_college_and_usn_data,
    resolve_organizations,
)
from .pdf_report import generate_pdf_report
from .schema_detector import infer_schema_and_relationships
from .security import (
    detect_file_type_label,
    mask_personal_value,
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


def _build_csv_preview(state: SessionState) -> Optional[dict]:
    if state.file_ext != ".csv" or not state.tables or state.csv_options is None:
        return None
    meta = state.tables[0]
    df = state.dataframes[meta.name]
    preview_df = df.head(8)
    preview_rows: List[Dict[str, Any]] = []
    for rec in preview_df.to_dict(orient="records"):
        row_obj: Dict[str, Any] = {}
        for k, v in rec.items():
            if v is None or (isinstance(v, float) and v != v):
                row_obj[str(k)] = None
            else:
                val = mask_personal_value(v, str(k))
                row_obj[str(k)] = val.item() if hasattr(val, "item") else val
        preview_rows.append(row_obj)
    opts = state.csv_options
    return {
        "options": {
            "delimiter": opts.delimiter,
            "encoding": opts.encoding,
            "decimal": opts.decimal,
            "thousands": opts.thousands,
            "dayfirst": opts.dayfirst,
            "has_header": opts.has_header,
        },
        "columns": meta.columns,
        "preview_rows": preview_rows,
        "total_rows": meta.row_count,
    }


def _serialize_session(state: SessionState, include_csv_preview: bool = False) -> dict:
    payload: Dict[str, Any] = {
        "session_id": state.session_id,
        "filename": state.filename,
        "format": state.file_format,
        "file_size_bytes": state.file_size_bytes,
        "table_count": len(state.tables),
        "total_rows": sum(m.row_count for m in state.tables),
        "requires_csv_confirmation": bool(include_csv_preview and state.file_ext == ".csv"),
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
                "object_type": m.object_type,
                "primary_keys": m.primary_keys,
            }
            for m in state.tables
        ],
    }
    if state.file_ext == ".csv":
        payload["csv_preview"] = _build_csv_preview(state)
    return payload


@app.post("/api/upload")
async def upload_database(file: UploadFile = File(...), preview: bool = False) -> dict:
    safe_name = sanitize_filename(file.filename)
    ext = validate_extension(safe_name)
    _, format_label = detect_file_type_label(ext)

    session_id, session_dir = session_store.create_session_dir()
    dest_path = session_dir / safe_name

    try:
        size_bytes = await save_upload_limited(file, dest_path)
        validate_magic_bytes(dest_path, ext)
        duck_conn, dfs, metas, declared_fks, csv_opts = ingest_file(dest_path, ext, safe_name)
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
        file_path=dest_path,
        file_ext=ext,
        declared_foreign_keys=declared_fks,
        csv_options=csv_opts,
    )
    session_store.put(state)
    return _serialize_session(state, include_csv_preview=preview)


class CsvReparsePayload(BaseModel):
    delimiter: str = ","
    encoding: str = "utf-8"
    decimal: Literal[".", ","] = "."
    thousands: Optional[Literal[".", ","]] = None
    dayfirst: bool = False
    has_header: bool = True


@app.post("/api/sessions/{session_id}/reparse-csv")
def reparse_csv_session(session_id: str, payload: CsvReparsePayload) -> dict:
    state = _get_session_or_404(session_id)
    if state.file_ext != ".csv" or state.file_path is None or not state.file_path.exists():
        raise HTTPException(status_code=400, detail="CSV re-parsing is only available for active CSV uploads.")
    if payload.delimiter not in {",", ";", "\t", "|"}:
        raise HTTPException(status_code=400, detail="Unsupported CSV delimiter.")
    opts = CsvOptions(
        delimiter=payload.delimiter,
        encoding=payload.encoding,
        decimal=payload.decimal,
        thousands=payload.thousands,
        dayfirst=payload.dayfirst,
        has_header=payload.has_header,
    )
    new_conn, new_dfs, new_metas, _, used_opts = ingest_file(
        state.file_path, state.file_ext, state.filename, csv_options=opts
    )
    try:
        state.duck_conn.close()
    except Exception:
        pass
    state.duck_conn = new_conn
    state.dataframes = new_dfs
    state.tables = new_metas
    state.csv_options = used_opts
    state.schema_override = {}
    state.cached_schema = None
    return _serialize_session(state, include_csv_preview=True)


@app.get("/api/sessions/{session_id}")
def get_session_info(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    return _serialize_session(state)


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
            state.dataframes,
            state.schema_override,
            tables_meta=state.tables,
            declared_foreign_keys=state.declared_foreign_keys,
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
    college_aliases = state.schema_override.get("college_aliases", {})
    return build_overview(
        duck_conn=state.duck_conn,
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
        selected_table=table,
        college_aliases=college_aliases,
    )


@app.get("/api/sessions/{session_id}/event-insights")
def get_event_insights(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    schema = get_resolved_schema(state)
    college_aliases = state.schema_override.get("college_aliases", {})
    return build_event_insights(
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
        college_aliases=college_aliases,
    )


class CollegeAliasUpdatePayload(BaseModel):
    confirm_aliases: Dict[str, str] = Field(default_factory=dict)
    remove_variants: List[str] = Field(default_factory=list)
    dismiss_suggestion_ids: List[str] = Field(default_factory=list)
    reset: bool = False


def _build_college_alias_response(state: SessionState) -> dict:
    schema = get_resolved_schema(state)
    excluded = {
        r["table"]
        for r in schema.get("rollup_tables", [])
        if r.get("exclude_from_totals", True)
    }
    active_tables = [m.name for m in state.tables if m.name not in excluded] or [m.name for m in state.tables]
    counts = collect_college_counts(state.dataframes, schema, active_tables)
    confirmed: Dict[str, str] = state.schema_override.get("college_aliases", {})
    dismissed = set(state.schema_override.get("dismissed_alias_ids", []))
    suggestions = [
        s for s in suggest_college_aliases(counts, confirmed) if s["id"] not in dismissed
    ]
    return {
        "has_college_column": bool(counts),
        "confirmed_aliases": confirmed,
        "suggested_merges": suggestions,
        "all_values": [
            {"value": k, "count": int(v)} for k, v in counts.most_common(100)
        ],
    }


@app.get("/api/sessions/{session_id}/college-aliases")
def get_college_aliases(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    return _build_college_alias_response(state)


@app.put("/api/sessions/{session_id}/college-aliases")
def update_college_aliases(session_id: str, payload: CollegeAliasUpdatePayload) -> dict:
    state = _get_session_or_404(session_id)
    if payload.reset:
        state.schema_override.pop("college_aliases", None)
        state.schema_override.pop("dismissed_alias_ids", None)
        return _build_college_alias_response(state)

    aliases = state.schema_override.setdefault("college_aliases", {})
    for variant, canonical in payload.confirm_aliases.items():
        v_clean = variant.strip()
        c_clean = canonical.strip()
        if v_clean and c_clean and v_clean != c_clean:
            aliases[v_clean] = c_clean
    for variant in payload.remove_variants:
        aliases.pop(variant, None)
    if payload.dismiss_suggestion_ids:
        dismissed = state.schema_override.setdefault("dismissed_alias_ids", [])
        for sid_item in payload.dismiss_suggestion_ids:
            if sid_item not in dismissed:
                dismissed.append(sid_item)
    return _build_college_alias_response(state)


class OrgDecisionPayload(BaseModel):
    action: Literal["accept", "reject", "rename", "split", "undo", "reset"]
    original: Optional[str] = None
    canonical: Optional[str] = None


class AliasesYamlPayload(BaseModel):
    yaml_text: str


def _build_org_resolver_response(state: SessionState) -> dict:
    schema = get_resolved_schema(state)
    excluded = {
        r["table"]
        for r in schema.get("rollup_tables", [])
        if r.get("exclude_from_totals", True)
    }
    active_tables = [m.name for m in state.tables if m.name not in excluded] or [m.name for m in state.tables]
    counts, usns = extract_college_and_usn_data(state.dataframes, schema, active_tables)
    if not counts:
        return {
            "has_org_column": False,
            "items": [],
            "summary": {
                "distinct_raw": 0,
                "distinct_canonical": 0,
                "auto_merged_variants": 0,
                "unreviewed_count": 0,
                "learned_usn_codes": {},
            },
            "canonical_counts": [],
        }
    resolved = resolve_organizations(counts, usns)
    resolved["has_org_column"] = True
    return resolved


@app.get("/api/sessions/{session_id}/org-resolver")
def get_org_resolver(session_id: str) -> dict:
    state = _get_session_or_404(session_id)
    return _build_org_resolver_response(state)


@app.post("/api/sessions/{session_id}/org-resolver/decision")
def post_org_resolver_decision(session_id: str, payload: OrgDecisionPayload) -> dict:
    state = _get_session_or_404(session_id)
    try:
        apply_review_decision(
            action=payload.action,
            original=payload.original,
            canonical=payload.canonical,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _build_org_resolver_response(state)


@app.get("/api/org-resolver/aliases-yaml")
def get_aliases_yaml() -> dict:
    text = DEFAULT_ALIASES_PATH.read_text(encoding="utf-8") if DEFAULT_ALIASES_PATH.exists() else ""
    return {"yaml_text": text}


@app.put("/api/org-resolver/aliases-yaml")
def put_aliases_yaml(payload: AliasesYamlPayload) -> dict:
    import yaml

    try:
        parsed = yaml.safe_load(payload.yaml_text)
    except yaml.YAMLError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid YAML syntax: {exc}") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="aliases.yaml must be a YAML mapping.")
    DEFAULT_ALIASES_PATH.parent.mkdir(parents=True, exist_ok=True)
    DEFAULT_ALIASES_PATH.write_text(payload.yaml_text, encoding="utf-8")
    return {"saved": True, "yaml_text": payload.yaml_text}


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
    college_aliases = state.schema_override.get("college_aliases", {})
    overview = build_overview(
        duck_conn=state.duck_conn,
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
        college_aliases=college_aliases,
    )
    event_insights = build_event_insights(
        dataframes=state.dataframes,
        tables_meta=state.tables,
        schema=schema,
        college_aliases=college_aliases,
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

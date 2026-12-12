"""FastAPI application entry point for Lumi-Analyze."""

from __future__ import annotations

from contextlib import asynccontextmanager
import shutil

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from .config import MAX_UPLOAD_BYTES, UPLOAD_ROOT
from .ingestion import ingest_file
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

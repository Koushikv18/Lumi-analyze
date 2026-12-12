"""In-memory session registry with strict disk cleanup on session end or expiry."""

from __future__ import annotations

import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import duckdb
import pandas as pd

from .config import SESSION_TTL_SECONDS, UPLOAD_ROOT
from .ingestion import CsvOptions, TableMeta


@dataclass
class SessionState:
    session_id: str
    filename: str
    file_format: str
    file_size_bytes: int
    upload_dir: Path
    duck_conn: duckdb.DuckDBPyConnection
    dataframes: Dict[str, pd.DataFrame]
    tables: List[TableMeta]
    file_path: Optional[Path] = None
    file_ext: str = ""
    declared_foreign_keys: List[Dict[str, str]] = field(default_factory=list)
    csv_options: Optional[CsvOptions] = None
    created_at: float = field(default_factory=time.time)
    last_accessed: float = field(default_factory=time.time)
    schema_override: Dict[str, Any] = field(default_factory=dict)
    cached_schema: Optional[Dict[str, Any]] = None


class SessionStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: Dict[str, SessionState] = {}

    def create_session_dir(self) -> tuple[str, Path]:
        session_id = uuid.uuid4().hex
        session_dir = UPLOAD_ROOT / session_id
        session_dir.mkdir(parents=True, exist_ok=True)
        return session_id, session_dir

    def put(self, state: SessionState) -> None:
        with self._lock:
            self._purge_expired_locked()
            self._sessions[state.session_id] = state

    def get(self, session_id: str) -> Optional[SessionState]:
        with self._lock:
            self._purge_expired_locked()
            state = self._sessions.get(session_id)
            if state is not None:
                state.last_accessed = time.time()
            return state

    def delete(self, session_id: str) -> bool:
        with self._lock:
            state = self._sessions.pop(session_id, None)
        if state is None:
            # Also ensure orphaned directory is removed if present
            orphan = UPLOAD_ROOT / session_id
            if orphan.exists():
                shutil.rmtree(orphan, ignore_errors=True)
            return False
        self._cleanup_state(state)
        return True

    def clear_all(self) -> None:
        with self._lock:
            states = list(self._sessions.values())
            self._sessions.clear()
        for st in states:
            self._cleanup_state(st)
        if UPLOAD_ROOT.exists():
            shutil.rmtree(UPLOAD_ROOT, ignore_errors=True)

    def _purge_expired_locked(self) -> None:
        now = time.time()
        expired_ids = [
            sid
            for sid, st in self._sessions.items()
            if (now - st.last_accessed) > SESSION_TTL_SECONDS
        ]
        for sid in expired_ids:
            st = self._sessions.pop(sid)
            self._cleanup_state(st)

    @staticmethod
    def _cleanup_state(state: SessionState) -> None:
        try:
            state.duck_conn.close()
        except Exception:
            pass
        shutil.rmtree(state.upload_dir, ignore_errors=True)


session_store = SessionStore()

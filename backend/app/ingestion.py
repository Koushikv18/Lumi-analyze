"""Dataset ingestion for CSV, XLSX, and read-only SQLite files into DuckDB."""

from __future__ import annotations

import datetime
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional
from zipfile import BadZipFile

import duckdb
import openpyxl
import pandas as pd
from fastapi import HTTPException

from .security import open_sqlite_readonly, quote_identifier

SUMMARY_TOKEN_RE = re.compile(r"^[A-Za-z0-9 _.\-()]+(=|:)\s*[\d.,]+")
EMAIL_LIKE_RE = re.compile(r"@")
LONG_DIGITS_RE = re.compile(r"\d{7,}")
TEAM_ID_PREFIX_RE = re.compile(r"^[A-Za-z]{1,8}[\-_]?\d+[A-Za-z0-9_\-]*$")
STATUS_NOISE_WORDS = {"done", "ok", "yes", "no", "na", "n/a", "absent", "present", "paid", "unpaid", "cancel", "cancelled", "pending"}
PHONE_OR_ID_TOKENS = {
    "phone",
    "mobile",
    "contact",
    "tel",
    "whatsapp",
    "usn",
    "id",
    "roll",
    "reg",
    "sku",
    "code",
    "zip",
    "postal",
    "pin",
}


@dataclass
class TableMeta:
    name: str
    sql_name: str
    row_count: int
    column_count: int
    columns: List[str]
    blank_rows_removed: int = 0
    header_row_index: Optional[int] = None  # 1-based Excel row if applicable
    banner_summary: List[str] = field(default_factory=list)


def _make_unique_headers(raw_headers: List[Any]) -> List[str]:
    seen: Dict[str, int] = {}
    result: List[str] = []
    for idx, h in enumerate(raw_headers):
        label = str(h).strip() if h is not None and str(h).strip() != "" else f"Column {idx + 1}"
        # Collapse newlines/whitespace inside headers
        label = re.sub(r"\s+", " ", label)
        if label in seen:
            seen[label] += 1
            result.append(f"{label} ({seen[label]})")
        else:
            seen[label] = 1
            result.append(label)
    return result


def _is_empty_cell(val: Any) -> bool:
    if val is None:
        return True
    if isinstance(val, float) and pd.isna(val):
        return True
    return str(val).strip() == ""


def _looks_like_data_value(val: Any) -> bool:
    if _is_empty_cell(val):
        return False
    if isinstance(val, (datetime.date, datetime.datetime, int, float)):
        return True
    s = str(val).strip()
    if EMAIL_LIKE_RE.search(s):
        return True
    digits = re.sub(r"[\s\-\+\(\).]", "", s)
    if LONG_DIGITS_RE.search(digits):
        return True
    return False


def _looks_like_banner_row(non_empty_vals: List[Any]) -> bool:
    if not non_empty_vals:
        return False
    if len(non_empty_vals) == 1:
        return True
    summary_hits = 0
    for v in non_empty_vals:
        s = str(v).strip()
        if SUMMARY_TOKEN_RE.match(s) or ("total" in s.lower() and ("=" in s or ":" in s or "-" in s)):
            summary_hits += 1
    return summary_hits >= 1


def _detect_excel_header_row(rows: List[List[Any]]) -> tuple[Optional[int], int, List[str]]:
    """
    Heuristically find the 0-based header row index and data start row index.
    Returns (header_idx_or_None, data_start_idx, banner_texts).
    """
    scan_limit = min(8, len(rows))
    best_idx: Optional[int] = None
    best_score = -1.0

    # Estimate typical width from top rows
    widths = [sum(1 for v in r if not _is_empty_cell(v)) for r in rows[:min(25, len(rows))]]
    modal_width = max(widths) if widths else 0

    for idx in range(scan_limit):
        row = rows[idx]
        non_empty = [v for v in row if not _is_empty_cell(v)]
        if len(non_empty) < 2 and modal_width >= 2:
            continue
        if any(_looks_like_data_value(v) for v in non_empty):
            continue
        if _looks_like_banner_row(non_empty):
            continue
        str_vals = [str(v).strip() for v in non_empty]
        avg_len = sum(len(s) for s in str_vals) / max(1, len(str_vals))
        uniqueness = len(set(s.lower() for s in str_vals)) / max(1, len(str_vals))
        if avg_len > 45 or uniqueness < 0.7:
            continue

        # Score favors wide rows with unique short labels near the top
        score = len(non_empty) * 2.0 + uniqueness * 3.0 - idx * 0.4
        # Bonus if next non-empty row looks like actual data
        for nxt in rows[idx + 1 : min(idx + 4, len(rows))]:
            nxt_non_empty = [v for v in nxt if not _is_empty_cell(v)]
            if nxt_non_empty:
                if any(_looks_like_data_value(v) for v in nxt_non_empty):
                    score += 4.0
                break
        if score > best_score:
            best_score = score
            best_idx = idx

    banner_texts: List[str] = []
    if best_idx is not None:
        for b_idx in range(best_idx):
            banner_texts.extend(str(v).strip() for v in rows[b_idx] if not _is_empty_cell(v))
        return best_idx, best_idx + 1, banner_texts

    # No explicit header row detected: check if row 0 is a single-cell title banner
    data_start = 0
    if rows:
        first_non_empty = [v for v in rows[0] if not _is_empty_cell(v)]
        if len(first_non_empty) == 1 and modal_width >= 3:
            banner_texts.append(str(first_non_empty[0]).strip())
            data_start = 1
    return None, data_start, banner_texts


def _is_valid_team_id(val: Any, allow_numeric: bool = False) -> Optional[str]:
    """Return normalized team ID if value looks like a team/registration ID, else None."""
    if _is_empty_cell(val):
        return None
    s = str(val).strip()
    if s.lower() in STATUS_NOISE_WORDS:
        return None
    head = s.split(" - ", 1)[0].strip()
    if TEAM_ID_PREFIX_RE.match(head):
        return head
    if allow_numeric and re.fullmatch(r"\d{1,12}(\.0)?", head):
        return head.removesuffix(".0")
    return None


def _forward_fill_team_ids(df: pd.DataFrame) -> pd.DataFrame:
    """
    Forward-fill team/registration IDs within contiguous blocks before dropping blank rows.
    Stops at blank rows and never propagates status text such as 'done'.
    """
    if df.empty or len(df.columns) == 0:
        return df

    work = df.replace(r"^\s*$", pd.NA, regex=True).copy()
    row_is_blank = work.isna().all(axis=1)

    for col_idx, col in enumerate(work.columns):
        col_lower = str(col).lower().strip()
        tokens = {t for t in re.split(r"[^a-z0-9]+", col_lower) if t}
        if tokens & {"usn", "student", "email", "phone", "mobile", "contact", "roll"}:
            continue

        is_id_header = (
            "id" in tokens
            or "team" in tokens
            or col_lower.endswith("_id")
            or col_lower.endswith(" id")
        )
        if not is_id_header and col_idx != 0:
            continue

        non_blank_col = work.loc[~row_is_blank, col].dropna()
        if non_blank_col.empty:
            continue

        allow_numeric = "team" in tokens
        valid_ids = [
            tid for v in non_blank_col.tolist() if (tid := _is_valid_team_id(v, allow_numeric=allow_numeric)) is not None
        ]
        if not valid_ids:
            continue

        # Only treat as block-grouped team ID if there are blank cells on non-empty rows
        missing_in_non_blank = int((~row_is_blank).sum()) - len(non_blank_col)
        if missing_in_non_blank <= 0:
            continue

        # Require alphanumeric team IDs unless header explicitly specifies 'team'
        if not allow_numeric and (len(valid_ids) / len(non_blank_col)) < 0.25:
            continue

        current_id: Optional[str] = None
        for idx in range(len(work)):
            if bool(row_is_blank.iloc[idx]):
                current_id = None
                continue

            val = work.iat[idx, col_idx]
            if not _is_empty_cell(val):
                tid = _is_valid_team_id(val, allow_numeric=allow_numeric)
                if tid is not None:
                    current_id = tid
                else:
                    # Single-cell section banner resets block
                    non_null_row_count = int(work.iloc[idx].notna().sum())
                    if non_null_row_count == 1:
                        current_id = None
            elif current_id is not None:
                work.iat[idx, col_idx] = current_id

    return work


def _clean_dataframe(df: pd.DataFrame) -> tuple[pd.DataFrame, int]:
    """Drop completely blank rows and columns, and normalize numeric phone/ID floats to strings."""
    initial_rows = len(df)
    # Replace whitespace-only strings with NA
    df = df.replace(r"^\s*$", pd.NA, regex=True)
    df = df.dropna(how="all").reset_index(drop=True)
    blank_removed = initial_rows - len(df)
    df = df.dropna(axis=1, how="all")

    def _to_clean_int_str(v: Any) -> Any:
        if v is None or (isinstance(v, float) and pd.isna(v)) or v is pd.NA:
            return None
        if isinstance(v, bool):
            return v
        if isinstance(v, float):
            if v.is_integer():
                return str(int(v))
            return str(v)
        if isinstance(v, int):
            return str(v)
        s = str(v).strip()
        if s.endswith(".0") and s[:-2].lstrip("-").isdigit():
            return s[:-2]
        return v

    for col in df.columns:
        non_null = df[col].dropna()
        if non_null.empty:
            continue

        col_tokens = {t for t in re.split(r"[^a-z0-9]+", str(col).lower()) if t}
        has_phone_or_id_header = bool(col_tokens & PHONE_OR_ID_TOKENS) or str(col).lower().endswith("_id")

        if pd.api.types.is_numeric_dtype(df[col]) and not pd.api.types.is_bool_dtype(df[col]):
            sample_vals = [float(x) for x in non_null.iloc[:250]]
            all_whole = all(x.is_integer() for x in sample_vals)
            long_digit_ratio = sum(1 for x in sample_vals if abs(x) >= 1_000_000) / len(sample_vals)
            if all_whole and (has_phone_or_id_header or long_digit_ratio >= 0.6):
                df[col] = df[col].map(_to_clean_int_str).astype(object)
            continue

        if df[col].dtype == object or pd.api.types.is_string_dtype(df[col]):
            sample_list = non_null.iloc[:250].tolist()
            has_str = any(isinstance(v, str) for v in sample_list)
            has_num = any(isinstance(v, (int, float)) and not isinstance(v, bool) for v in sample_list)
            has_dot_zero = any(
                isinstance(v, str) and v.strip().endswith(".0") and v.strip()[:-2].lstrip("-").isdigit()
                for v in sample_list
            )
            if (has_str and has_num) or (has_phone_or_id_header and (has_num or has_dot_zero)):
                df[col] = df[col].map(_to_clean_int_str).astype(object)
    return df, blank_removed


def _sanitize_sql_name(name: str, used: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9_]+", "_", name.strip()).strip("_").lower() or "table"
    if base[0].isdigit():
        base = f"t_{base}"
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}_{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def _register_duckdb_tables(
    conn: duckdb.DuckDBPyConnection, dataframes: Dict[str, pd.DataFrame]
) -> Dict[str, str]:
    """Register each DataFrame as a materialized DuckDB table and return {display_name: sql_name}."""
    used: set[str] = set()
    sql_names: Dict[str, str] = {}
    for name, df in dataframes.items():
        sql_name = _sanitize_sql_name(name, used)
        sql_names[name] = sql_name
        tmp_view = f"__tmp_{sql_name}"
        # Ensure all column names are strings
        df_copy = df.copy()
        df_copy.columns = [str(c) for c in df_copy.columns]
        conn.register(tmp_view, df_copy)
        conn.execute(f"CREATE TABLE {quote_identifier(sql_name)} AS SELECT * FROM {quote_identifier(tmp_view)}")
        conn.unregister(tmp_view)
    return sql_names


def load_csv(file_path: Path, original_name: str) -> tuple[Dict[str, pd.DataFrame], List[TableMeta]]:
    last_error: Optional[Exception] = None
    df: Optional[pd.DataFrame] = None
    for encoding in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            df = pd.read_csv(file_path, encoding=encoding, keep_default_na=True, skip_blank_lines=False)
            break
        except UnicodeDecodeError as exc:
            last_error = exc
        except pd.errors.EmptyDataError as exc:
            raise HTTPException(status_code=400, detail="CSV file has no columns or rows.") from exc
        except pd.errors.ParserError as exc:
            raise HTTPException(status_code=400, detail=f"Malformed CSV syntax: {exc}") from exc
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not parse CSV file: {exc}") from exc

    if df is None:
        raise HTTPException(status_code=400, detail=f"Unable to decode CSV text: {last_error}")

    df = _forward_fill_team_ids(df)
    df, blank_removed = _clean_dataframe(df)
    if df.empty or len(df.columns) == 0:
        raise HTTPException(status_code=400, detail="CSV file contains no non-empty rows or columns.")

    df.columns = _make_unique_headers(list(df.columns))
    table_name = Path(original_name).stem or "dataset"
    meta = TableMeta(
        name=table_name,
        sql_name="",
        row_count=len(df),
        column_count=len(df.columns),
        columns=list(df.columns),
        blank_rows_removed=blank_removed,
        header_row_index=1,
    )
    return {table_name: df}, [meta]


def load_xlsx(file_path: Path) -> tuple[Dict[str, pd.DataFrame], List[TableMeta]]:
    try:
        wb = openpyxl.load_workbook(file_path, read_only=True, data_only=True)
    except (BadZipFile, KeyError, ValueError, OSError) as exc:
        raise HTTPException(status_code=400, detail=f"Corrupt or unreadable Excel (.xlsx) file: {exc}") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to open Excel workbook: {exc}") from exc

    dfs: Dict[str, pd.DataFrame] = {}
    metas: List[TableMeta] = []

    try:
        if not wb.sheetnames:
            raise HTTPException(status_code=400, detail="Excel workbook contains no worksheets.")

        for sheet_name in wb.sheetnames:
            ws = wb[sheet_name]
            raw_rows: List[List[Any]] = []
            max_width = 0
            for row in ws.iter_rows(values_only=True):
                row_list = list(row)
                # Trim trailing empty cells per row
                while row_list and _is_empty_cell(row_list[-1]):
                    row_list.pop()
                if row_list:
                    max_width = max(max_width, len(row_list))
                raw_rows.append(row_list)

            # Trim trailing completely empty rows
            while raw_rows and not raw_rows[-1]:
                raw_rows.pop()

            if not raw_rows or max_width == 0:
                continue

            # Pad rows to uniform width
            padded = [r + [None] * (max_width - len(r)) for r in raw_rows]
            header_idx, data_start, banner_texts = _detect_excel_header_row(padded)
            data_rows = padded[data_start:]
            if not data_rows:
                continue

            if header_idx is not None:
                raw_headers = padded[header_idx]
            else:
                raw_headers = [f"Column {i + 1}" for i in range(max_width)]

            # Drop columns that are completely empty in data_rows
            active_col_indices = [
                c for c in range(max_width) if any(not _is_empty_cell(r[c]) for r in data_rows)
            ]
            if not active_col_indices:
                continue

            headers = _make_unique_headers([raw_headers[c] for c in active_col_indices])
            filtered_rows = [[r[c] for c in active_col_indices] for r in data_rows]
            df = pd.DataFrame(filtered_rows, columns=headers)
            df = _forward_fill_team_ids(df)
            df, blank_removed = _clean_dataframe(df)
            if df.empty or len(df.columns) == 0:
                continue

            # Re-ensure clean unique string headers after cleaning
            df.columns = _make_unique_headers(list(df.columns))
            dfs[sheet_name] = df
            metas.append(
                TableMeta(
                    name=sheet_name,
                    sql_name="",
                    row_count=len(df),
                    column_count=len(df.columns),
                    columns=list(df.columns),
                    blank_rows_removed=blank_removed,
                    header_row_index=(header_idx + 1) if header_idx is not None else None,
                    banner_summary=banner_texts[:6],
                )
            )
    finally:
        wb.close()

    if not dfs:
        raise HTTPException(
            status_code=400,
            detail="Excel workbook contains no non-empty tabular worksheets.",
        )
    return dfs, metas


def load_sqlite(file_path: Path) -> tuple[Dict[str, pd.DataFrame], List[TableMeta]]:
    conn = open_sqlite_readonly(file_path)
    dfs: Dict[str, pd.DataFrame] = {}
    metas: List[TableMeta] = []
    try:
        cur = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
        table_names = [row[0] for row in cur.fetchall()]
        if not table_names:
            raise HTTPException(
                status_code=400,
                detail="SQLite database contains no user tables.",
            )

        for tname in table_names:
            try:
                df = pd.read_sql_query(f"SELECT * FROM {quote_identifier(tname)}", conn)
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail=f"Failed to read SQLite table '{tname}': {exc}",
                ) from exc
            df, blank_removed = _clean_dataframe(df)
            df.columns = _make_unique_headers(list(df.columns))
            dfs[tname] = df
            metas.append(
                TableMeta(
                    name=tname,
                    sql_name="",
                    row_count=len(df),
                    column_count=len(df.columns),
                    columns=list(df.columns),
                    blank_rows_removed=blank_removed,
                    header_row_index=None,
                )
            )
    finally:
        conn.close()

    return dfs, metas


def ingest_file(
    file_path: Path, ext: str, original_name: str
) -> tuple[duckdb.DuckDBPyConnection, Dict[str, pd.DataFrame], List[TableMeta]]:
    """Ingest CSV, XLSX, or SQLite into a fresh local DuckDB connection."""
    if ext == ".csv":
        dfs, metas = load_csv(file_path, original_name)
    elif ext == ".xlsx":
        dfs, metas = load_xlsx(file_path)
    elif ext in {".sqlite", ".db", ".sqlite3"}:
        dfs, metas = load_sqlite(file_path)
    else:
        raise HTTPException(status_code=400, detail=f"Unsupported extension: {ext}")

    duck_conn = duckdb.connect(database=":memory:")
    sql_names = _register_duckdb_tables(duck_conn, dfs)
    for meta in metas:
        meta.sql_name = sql_names[meta.name]
    return duck_conn, dfs, metas

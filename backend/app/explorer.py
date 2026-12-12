"""DuckDB-powered table explorer with safe parameterized filter, sort, group-by, and PII masking."""

from __future__ import annotations

import datetime
import math
from typing import Any, Dict, List, Literal, Optional

import duckdb
import pandas as pd
from fastapi import HTTPException

from .ingestion import TableMeta
from .security import mask_email, mask_name, mask_personal_value, mask_phone, mask_student_id, quote_identifier

FilterOp = Literal["contains", "eq", "neq", "gt", "lt", "gte", "lte", "is_null", "not_null"]
AggFunc = Literal["count", "sum", "avg", "min", "max"]


def _to_json_safe(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, float) and (math.isnan(val) or math.isinf(val)):
        return None
    if isinstance(val, (pd.Timestamp, datetime.datetime, datetime.date)):
        return val.isoformat()
    if hasattr(val, "item"):
        try:
            return val.item()
        except Exception:
            return str(val)
    return val


def _apply_mask(val: Any, col_meta: Optional[Dict[str, Any]], col_name: str) -> Any:
    if val is None:
        return None
    if col_meta:
        subtype = col_meta.get("pii_subtype")
        role = col_meta.get("semantic_role")
        if col_meta.get("mask_by_default"):
            if subtype == "email":
                return mask_email(str(val))
            if subtype == "phone":
                return mask_phone(str(val))
            if subtype == "name":
                return mask_name(str(val))
            if role == "student_id":
                return mask_student_id(str(val))
            s = str(val)
            return f"{s[:2]}***" if len(s) > 2 else "***"
    return mask_personal_value(val, col_name)


def query_table_explorer(
    duck_conn: duckdb.DuckDBPyConnection,
    meta: TableMeta,
    df_columns: List[str],
    schema_cols: List[Dict[str, Any]],
    search: Optional[str] = None,
    filters: Optional[List[Dict[str, str]]] = None,
    sort_by: Optional[str] = None,
    sort_dir: Literal["asc", "desc"] = "asc",
    group_by: Optional[str] = None,
    agg_column: Optional[str] = None,
    agg_func: AggFunc = "count",
    page: int = 1,
    page_size: int = 25,
    mask_pii: bool = True,
) -> Dict[str, Any]:
    """Execute a parameterized DuckDB query for rows or grouped aggregations."""
    col_set = set(df_columns)
    col_meta_map = {c["column"]: c for c in schema_cols}
    sql_table = quote_identifier(meta.sql_name)

    where_clauses: List[str] = []
    params: List[Any] = []

    if search and search.strip():
        needle = f"%{search.strip()}%"
        or_parts = [f"CAST({quote_identifier(c)} AS VARCHAR) ILIKE ?" for c in df_columns]
        if or_parts:
            where_clauses.append("(" + " OR ".join(or_parts) + ")")
            params.extend([needle] * len(or_parts))

    for flt in filters or []:
        col = flt.get("column", "")
        op = flt.get("op", "contains")
        val = flt.get("value", "")
        if col not in col_set:
            raise HTTPException(status_code=400, detail=f"Unknown filter column '{col}'.")
        qcol = quote_identifier(col)
        if op == "is_null":
            where_clauses.append(f"({qcol} IS NULL OR TRIM(CAST({qcol} AS VARCHAR)) = '')")
        elif op == "not_null":
            where_clauses.append(f"({qcol} IS NOT NULL AND TRIM(CAST({qcol} AS VARCHAR)) <> '')")
        elif op == "contains":
            where_clauses.append(f"CAST({qcol} AS VARCHAR) ILIKE ?")
            params.append(f"%{val}%")
        elif op == "eq":
            where_clauses.append(f"CAST({qcol} AS VARCHAR) = ?")
            params.append(val)
        elif op == "neq":
            where_clauses.append(f"COALESCE(CAST({qcol} AS VARCHAR), '') <> ?")
            params.append(val)
        elif op in {"gt", "lt", "gte", "lte"}:
            sql_op = {"gt": ">", "lt": "<", "gte": ">=", "lte": "<="}[op]
            try:
                num_val = float(val)
                where_clauses.append(f"TRY_CAST({qcol} AS DOUBLE) {sql_op} ?")
                params.append(num_val)
            except ValueError:
                where_clauses.append(f"CAST({qcol} AS VARCHAR) {sql_op} ?")
                params.append(val)

    where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
    safe_dir = "DESC" if str(sort_dir).lower() == "desc" else "ASC"
    limit = max(1, min(100, int(page_size)))
    offset = max(0, (max(1, int(page)) - 1) * limit)

    if group_by:
        if group_by not in col_set:
            raise HTTPException(status_code=400, detail=f"Unknown group_by column '{group_by}'.")
        qg = quote_identifier(group_by)

        agg_alias = "row_count"
        if agg_func == "count" or not agg_column:
            agg_expr = "COUNT(*)"
            agg_alias = "row_count"
        else:
            if agg_column not in col_set:
                raise HTTPException(status_code=400, detail=f"Unknown aggregation column '{agg_column}'.")
            target_meta = col_meta_map.get(agg_column, {})
            is_protected = (
                target_meta.get("type") == "personal_data"
                or bool(target_meta.get("mask_by_default"))
            )
            if mask_pii and is_protected:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Only 'count' aggregation is allowed on masked or personal column "
                        f"'{agg_column}' while PII masking is enabled."
                    ),
                )
            qa = quote_identifier(agg_column)
            sql_fn = {"sum": "SUM", "avg": "AVG", "min": "MIN", "max": "MAX"}[agg_func]
            if agg_func in {"sum", "avg"}:
                agg_expr = f"ROUND({sql_fn}(TRY_CAST({qa} AS DOUBLE)), 2)"
            else:
                agg_expr = f"{sql_fn}({qa})"
            agg_alias = f"{agg_func}_{agg_column}"

        count_sql = (
            f"SELECT COUNT(*) FROM ("
            f"SELECT COALESCE(NULLIF(TRIM(CAST({qg} AS VARCHAR)), ''), '(Missing)') AS grp "
            f"FROM {sql_table} {where_sql} GROUP BY 1)"
        )
        total_rows = int(duck_conn.execute(count_sql, params).fetchone()[0])

        order_sql = f"ORDER BY {quote_identifier(agg_alias)} DESC, 1 ASC"
        if sort_by == group_by:
            order_sql = f"ORDER BY 1 {safe_dir}"
        elif sort_by == agg_alias:
            order_sql = f"ORDER BY 2 {safe_dir}, 1 ASC"

        query_sql = (
            f"SELECT COALESCE(NULLIF(TRIM(CAST({qg} AS VARCHAR)), ''), '(Missing)') AS {qg}, "
            f"{agg_expr} AS {quote_identifier(agg_alias)} "
            f"FROM {sql_table} {where_sql} "
            f"GROUP BY 1 {order_sql} LIMIT ? OFFSET ?"
        )
        res_df = duck_conn.execute(query_sql, params + [limit, offset]).fetchdf()
        out_cols = list(res_df.columns)
        rows = []
        for rec in res_df.to_dict(orient="records"):
            cleaned = {}
            for k, v in rec.items():
                val = _to_json_safe(v)
                if mask_pii and k == group_by:
                    val = _apply_mask(val, col_meta_map.get(group_by), group_by)
                cleaned[k] = val
            rows.append(cleaned)

        return {
            "mode": "grouped",
            "table": meta.name,
            "columns": out_cols,
            "rows": rows,
            "total_rows": total_rows,
            "page": max(1, int(page)),
            "page_size": limit,
            "total_pages": max(1, math.ceil(total_rows / limit)),
            "mask_pii": mask_pii,
        }

    # Standard row explorer
    total_rows = int(
        duck_conn.execute(f"SELECT COUNT(*) FROM {sql_table} {where_sql}", params).fetchone()[0]
    )
    order_sql = ""
    if sort_by:
        if sort_by not in col_set:
            raise HTTPException(status_code=400, detail=f"Unknown sort column '{sort_by}'.")
        order_sql = f"ORDER BY {quote_identifier(sort_by)} {safe_dir} NULLS LAST"

    select_cols = ", ".join(quote_identifier(c) for c in df_columns)
    query_sql = f"SELECT {select_cols} FROM {sql_table} {where_sql} {order_sql} LIMIT ? OFFSET ?"
    res_df = duck_conn.execute(query_sql, params + [limit, offset]).fetchdf()

    rows = []
    for rec in res_df.to_dict(orient="records"):
        cleaned = {}
        for k, v in rec.items():
            val = _to_json_safe(v)
            if mask_pii:
                val = _apply_mask(val, col_meta_map.get(k), k)
            cleaned[k] = val
        rows.append(cleaned)

    return {
        "mode": "rows",
        "table": meta.name,
        "columns": df_columns,
        "rows": rows,
        "total_rows": total_rows,
        "page": max(1, int(page)),
        "page_size": limit,
        "total_pages": max(1, math.ceil(total_rows / limit)),
        "mask_pii": mask_pii,
    }

"""Automatic dataset overview analytics powered by DuckDB and detected schema."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

import duckdb
import pandas as pd

from .ingestion import TableMeta
from .org_resolver import extract_college_and_usn_data, resolve_organizations
from .security import mask_personal_value, quote_identifier


def _get_excluded_rollups(schema: Dict[str, Any]) -> set[str]:
    return {
        r["table"]
        for r in schema.get("rollup_tables", [])
        if r.get("exclude_from_totals", True)
    }


def _duck_row_count(conn: duckdb.DuckDBPyConnection, sql_name: str) -> int:
    res = conn.execute(f"SELECT COUNT(*) FROM {quote_identifier(sql_name)}").fetchone()
    return int(res[0]) if res else 0


def _duck_exact_duplicate_count(
    conn: duckdb.DuckDBPyConnection, sql_name: str, columns: List[str]
) -> int:
    if not columns:
        return 0
    total = _duck_row_count(conn, sql_name)
    col_list = ", ".join(quote_identifier(c) for c in columns)
    distinct_res = conn.execute(
        f"SELECT COUNT(*) FROM (SELECT DISTINCT {col_list} FROM {quote_identifier(sql_name)})"
    ).fetchone()
    distinct_count = int(distinct_res[0]) if distinct_res else total
    return max(0, total - distinct_count)


def _compute_numeric_distribution(series: pd.Series, col_name: str, table_name: str) -> Optional[Dict[str, Any]]:
    cleaned = series.dropna()
    if cleaned.empty:
        return None
    # Coerce currency/formatted strings if needed
    if not pd.api.types.is_numeric_dtype(cleaned):
        cleaned = pd.to_numeric(
            cleaned.astype(str).str.replace(r"[,$₹€£%\s]", "", regex=True),
            errors="coerce",
        ).dropna()
    else:
        cleaned = pd.to_numeric(cleaned, errors="coerce").dropna()

    if len(cleaned) < 2:
        return None

    vals = cleaned.astype(float)
    vmin = float(vals.min())
    vmax = float(vals.max())
    vmean = float(vals.mean())
    vmedian = float(vals.median())

    bins: List[Dict[str, Any]] = []
    if math.isclose(vmin, vmax):
        bins.append({"range": f"{vmin:g}", "count": int(len(vals))})
    else:
        num_bins = min(10, max(4, int(vals.nunique())))
        counts, edges = pd.cut(vals, bins=num_bins, retbins=True, include_lowest=True)
        vc = counts.value_counts(sort=False)
        for interval, cnt in vc.items():
            bins.append(
                {
                    "range": f"{interval.left:.1f}–{interval.right:.1f}",
                    "count": int(cnt),
                }
            )

    return {
        "table": table_name,
        "column": col_name,
        "count": int(len(vals)),
        "min": round(vmin, 2),
        "max": round(vmax, 2),
        "mean": round(vmean, 2),
        "median": round(vmedian, 2),
        "histogram": bins,
    }


def _compute_time_trend(
    series: pd.Series, col_name: str, table_name: str, dayfirst: bool = False
) -> Optional[Dict[str, Any]]:
    parsed = pd.to_datetime(series.dropna(), errors="coerce", format="mixed", dayfirst=dayfirst).dropna()
    if parsed.empty:
        return None

    min_dt = parsed.min()
    max_dt = parsed.max()
    span_days = max(0, (max_dt - min_dt).days)
    if span_days <= 60:
        granularity = "day"
        periods = parsed.dt.strftime("%Y-%m-%d")
    elif span_days <= 365:
        granularity = "week"
        periods = parsed.dt.to_period("W").apply(lambda p: p.start_time.strftime("%Y-%m-%d"))
    else:
        granularity = "month"
        periods = parsed.dt.strftime("%Y-%m")

    vc = periods.value_counts().sort_index()
    points = [{"period": str(k), "count": int(v)} for k, v in vc.items()]
    return {
        "table": table_name,
        "column": col_name,
        "granularity": granularity,
        "min_date": min_dt.strftime("%Y-%m-%d"),
        "max_date": max_dt.strftime("%Y-%m-%d"),
        "total_records": int(len(parsed)),
        "series": points,
    }


def build_overview(
    duck_conn: duckdb.DuckDBPyConnection,
    dataframes: Dict[str, pd.DataFrame],
    tables_meta: List[TableMeta],
    schema: Dict[str, Any],
    selected_table: Optional[str] = None,
    college_aliases: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Compute overview metrics, distributions, trends over time, and top categories."""
    college_aliases = college_aliases or {}
    excluded_rollups = _get_excluded_rollups(schema)
    meta_by_name = {m.name: m for m in tables_meta}

    if selected_table and selected_table in dataframes:
        active_names = [selected_table]
    else:
        active_names = [m.name for m in tables_meta if m.name not in excluded_rollups]
        if not active_names:
            active_names = [m.name for m in tables_meta]

    table_summaries: List[Dict[str, Any]] = []
    missing_columns: List[Dict[str, Any]] = []
    numeric_distributions: List[Dict[str, Any]] = []
    time_trends: List[Dict[str, Any]] = []
    top_categories: List[Dict[str, Any]] = []

    # Pre-resolve college canonicals across active scope so Overview charts match canonical names
    college_counts_raw, usns_by_val = extract_college_and_usn_data(dataframes, schema, active_names)
    college_raw_to_canon: Dict[str, str] = {}
    college_unreviewed = 0
    if college_counts_raw:
        org_res = resolve_organizations(college_counts_raw, usns_by_val)
        college_unreviewed = org_res["summary"]["unreviewed_count"]
        for item in org_res["items"]:
            canon = college_aliases.get(item["original"], item["canonical"])
            canon = college_aliases.get(canon, canon)
            college_raw_to_canon[item["original"]] = canon

    total_rows = 0
    total_cells = 0
    total_missing = 0
    total_exact_dups = 0

    for m in tables_meta:
        df = dataframes[m.name]
        row_cnt = _duck_row_count(duck_conn, m.sql_name)
        dup_cnt = _duck_exact_duplicate_count(duck_conn, m.sql_name, list(df.columns))
        cols_schema = schema["tables"].get(m.name, [])
        miss_cnt = sum(c["missing_count"] for c in cols_schema)
        cell_cnt = row_cnt * max(1, len(df.columns))
        is_excluded = m.name in excluded_rollups

        table_summaries.append(
            {
                "table": m.name,
                "row_count": row_cnt,
                "column_count": len(df.columns),
                "missing_cells": miss_cnt,
                "missing_pct": round((miss_cnt / cell_cnt) * 100, 1) if cell_cnt else 0.0,
                "duplicate_rows": dup_cnt,
                "excluded_rollup": is_excluded,
            }
        )

    for tname in active_names:
        m = meta_by_name[tname]
        df = dataframes[tname]
        row_cnt = _duck_row_count(duck_conn, m.sql_name)
        dup_cnt = _duck_exact_duplicate_count(duck_conn, m.sql_name, list(df.columns))
        cols_schema = schema["tables"].get(tname, [])
        miss_cnt = sum(c["missing_count"] for c in cols_schema)

        total_rows += row_cnt
        total_cells += row_cnt * len(df.columns)
        total_missing += miss_cnt
        total_exact_dups += dup_cnt

        for c in cols_schema:
            col_name = c["column"]
            if c["missing_count"] > 0:
                missing_columns.append(
                    {
                        "table": tname,
                        "column": col_name,
                        "missing_count": c["missing_count"],
                        "missing_pct": c["missing_pct"],
                        "type": c["type"],
                    }
                )

            if c["type"] == "number":
                dist = _compute_numeric_distribution(df[col_name], col_name, tname)
                if dist is not None:
                    numeric_distributions.append(dist)
            elif c["type"] == "date":
                trend = _compute_time_trend(df[col_name], col_name, tname, dayfirst=m.dayfirst)
                if trend is not None:
                    time_trends.append(trend)
            elif c["type"] == "category" and not c.get("mask_by_default"):
                vc_raw = df[col_name].dropna().astype(str).str.strip()
                if c.get("semantic_role") == "college" and college_raw_to_canon:
                    vc = vc_raw.map(lambda val: college_raw_to_canon.get(val, college_aliases.get(val, val)))
                else:
                    vc = vc_raw.str.replace(r"\s+", " ", regex=True)
                    if c.get("semantic_role") == "college" and college_aliases:
                        vc = vc.map(lambda val: college_aliases.get(val, val))
                vc = vc[vc != ""].value_counts().head(10)
                if not vc.empty:
                    top_categories.append(
                        {
                            "table": tname,
                            "column": col_name,
                            "unique_count": c["unique_count"],
                            "unreviewed_count": college_unreviewed if c.get("semantic_role") == "college" else 0,
                            "values": [
                                {
                                    "label": str(mask_personal_value(k, col_name)),
                                    "count": int(v),
                                }
                                for k, v in vc.items()
                            ],
                        }
                    )

    # Sort missing columns descending by missing_count
    missing_columns.sort(key=lambda x: (-x["missing_count"], -x["missing_pct"]))

    # Aggregate category columns across tables when viewing all tables and schemas share semantic_role or column name
    aggregated_categories: List[Dict[str, Any]] = []
    if not selected_table and len(active_names) > 1:
        # Group by semantic_role (e.g. college, track) or normalized column name
        role_buckets: Dict[str, List[pd.Series]] = {}
        role_labels: Dict[str, str] = {}
        for tname in active_names:
            df = dataframes[tname]
            for c in schema["tables"].get(tname, []):
                if c["type"] == "category" and not c.get("mask_by_default"):
                    key = c.get("semantic_role") or c["column"].strip().lower()
                    s_raw = df[c["column"]].dropna().astype(str).str.strip()
                    if c.get("semantic_role") == "college" and college_raw_to_canon:
                        s_clean = s_raw.map(
                            lambda val: college_raw_to_canon.get(val, college_aliases.get(val, val))
                        )
                    else:
                        s_clean = s_raw.str.replace(r"\s+", " ", regex=True)
                        if c.get("semantic_role") == "college" and college_aliases:
                            s_clean = s_clean.map(lambda val: college_aliases.get(val, val))
                    role_buckets.setdefault(key, []).append(s_clean)
                    role_labels.setdefault(key, c.get("semantic_role") or c["column"])

        for key, series_list in role_buckets.items():
            combined = pd.concat(series_list, ignore_index=True)
            combined = combined[combined != ""]
            if combined.empty:
                continue
            vc = combined.value_counts().head(12)
            aggregated_categories.append(
                {
                    "table": "All Active Tables",
                    "column": role_labels[key].replace("_", " ").title(),
                    "unique_count": int(combined.nunique()),
                    "unreviewed_count": college_unreviewed if key == "college" else 0,
                    "values": [
                        {
                            "label": str(mask_personal_value(k, key)),
                            "count": int(v),
                        }
                        for k, v in vc.items()
                    ],
                }
            )

    display_categories = aggregated_categories[:8] if aggregated_categories else top_categories[:8]

    return {
        "scope": selected_table or "all_active",
        "excluded_rollups": sorted(excluded_rollups),
        "kpis": {
            "active_table_count": len(active_names),
            "total_table_count": len(tables_meta),
            "total_rows": total_rows,
            "total_columns": sum(len(dataframes[t].columns) for t in active_names),
            "missing_cells": total_missing,
            "missing_pct": round((total_missing / total_cells) * 100, 2) if total_cells else 0.0,
            "duplicate_rows": total_exact_dups,
        },
        "table_summaries": table_summaries,
        "missing_columns": missing_columns[:20],
        "numeric_distributions": numeric_distributions[:8],
        "time_trends": time_trends[:6],
        "top_categories": display_categories,
    }

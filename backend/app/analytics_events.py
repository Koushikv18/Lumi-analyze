"""Adaptive event insights derived strictly from detected schema and semantic roles."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional, Set

import pandas as pd

from .ingestion import TableMeta
from .org_resolver import extract_college_and_usn_data, resolve_organizations
from .security import mask_email, mask_phone

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
POSITIVE_ATTENDANCE = {"present", "attended", "yes", "y", "true", "1", "checked_in", "checked in", "p"}
NEGATIVE_ATTENDANCE = {"absent", "no", "n", "false", "0", "no_show", "no-show", "noshow", "a"}
POSITIVE_PAYMENT = {"paid", "completed", "success", "succeeded", "confirmed", "yes", "y", "true", "1", "settled"}
NEGATIVE_PAYMENT = {"unpaid", "pending", "failed", "refunded", "cancelled", "canceled", "no", "n", "false", "0"}


def _get_excluded_rollups(schema: Dict[str, Any]) -> Set[str]:
    return {
        r["table"]
        for r in schema.get("rollup_tables", [])
        if r.get("exclude_from_totals", True)
    }


def _find_cols_by_role(schema_cols: List[Dict[str, Any]], role: str) -> List[Dict[str, Any]]:
    return [c for c in schema_cols if c.get("semantic_role") == role]


def _normalize_email(val: Any) -> Optional[str]:
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return None
    s = str(val).strip().lower()
    if EMAIL_RE.match(s):
        return s
    return None


def _normalize_id(val: Any) -> Optional[str]:
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return None
    s = re.sub(r"\s+", "", str(val).strip().upper())
    return s or None


def _is_multi_table_event_workbook(active_tables: List[str], schema: Dict[str, Any]) -> bool:
    if len(active_tables) < 2:
        return False
    # Multi-table workbook represents events if >=2 tables share attendee/registration roles
    # (e.g. email, person_name, college, student_id, identifier, event_name)
    participant_table_hits = 0
    for tname in active_tables:
        roles = {c.get("semantic_role") for c in schema["tables"].get(tname, [])}
        if roles & {"email", "person_name", "college", "student_id"}:
            participant_table_hits += 1
    return participant_table_hits >= 2


def _collect_records_with_event(
    dataframes: Dict[str, pd.DataFrame],
    active_tables: List[str],
    schema: Dict[str, Any],
) -> tuple[bool, List[Dict[str, Any]]]:
    """
    Build normalized event-tagged rows across active tables when event signals exist.
    Returns (is_event_dataset, list_of_event_contexts).
    """
    multi_event = _is_multi_table_event_workbook(active_tables, schema)
    single_event_cols: Dict[str, str] = {}
    for tname in active_tables:
        ev_cols = _find_cols_by_role(schema["tables"].get(tname, []), "event_name")
        if ev_cols:
            single_event_cols[tname] = ev_cols[0]["column"]

    if not multi_event and not single_event_cols:
        # Check if single table has registration/attendee roles (e.g. college + email/attendance/payment)
        for tname in active_tables:
            roles = {c.get("semantic_role") for c in schema["tables"].get(tname, [])}
            if (roles & {"attendance", "payment_status"}) and (roles & {"email", "person_name", "student_id", "college"}):
                return True, [{"table": tname, "event_col": None}]
        return False, []

    contexts = []
    for tname in active_tables:
        if single_event_cols.get(tname):
            contexts.append({"table": tname, "event_col": single_event_cols[tname]})
        elif multi_event:
            contexts.append({"table": tname, "event_col": None})
    return bool(contexts), contexts


def build_event_insights(
    dataframes: Dict[str, pd.DataFrame],
    tables_meta: List[TableMeta],
    schema: Dict[str, Any],
    college_aliases: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """Compute adaptive event analytics, hiding any panel the data cannot support."""
    college_aliases = college_aliases or {}
    excluded_rollups = _get_excluded_rollups(schema)
    active_tables = [m.name for m in tables_meta if m.name not in excluded_rollups]
    if not active_tables:
        active_tables = [m.name for m in tables_meta]

    is_event, contexts = _collect_records_with_event(dataframes, active_tables, schema)
    if not is_event:
        return {
            "is_event_dataset": False,
            "supported_panels": [],
            "excluded_rollups": sorted(excluded_rollups),
            "registrations_per_event": None,
            "registrations_over_time": None,
            "peak_periods": None,
            "repeat_attendees": None,
            "college_split": None,
            "department_split": None,
            "attendance_conversion": None,
            "payment_conversion": None,
        }

    # 1. Registrations per event
    event_counts: List[Dict[str, Any]] = []
    for ctx in contexts:
        tname = ctx["table"]
        df = dataframes[tname]
        t_schema = schema["tables"].get(tname, [])
        ev_col = ctx["event_col"]
        id_cols = _find_cols_by_role(t_schema, "identifier")

        if ev_col:
            grouped = df.groupby(df[ev_col].fillna("Unspecified").astype(str).str.strip(), dropna=False)
            for ev_name, grp in grouped:
                if not ev_name:
                    ev_name = "Unspecified"
                distinct_ids = 0
                if id_cols:
                    id_series = grp[id_cols[0]["column"]].dropna().astype(str).str.strip()
                    distinct_ids = int(id_series[id_series != ""].nunique())
                event_counts.append(
                    {
                        "event": ev_name,
                        "registrations": int(len(grp)),
                        "distinct_ids": distinct_ids,
                    }
                )
        elif len(contexts) > 1:
            # Table name itself is the event
            distinct_ids = 0
            if id_cols:
                id_series = df[id_cols[0]["column"]].dropna().astype(str).str.strip()
                # Count IDs excluding obvious status keywords like 'done'
                valid_ids = id_series[
                    (id_series != "") & (~id_series.str.lower().isin({"done", "ok", "na", "n/a"}))
                ]
                distinct_ids = int(valid_ids.nunique())
            event_counts.append(
                {
                    "event": tname,
                    "registrations": int(len(df)),
                    "distinct_ids": distinct_ids,
                }
            )

    registrations_per_event = None
    if len(event_counts) >= 1:
        # Merge identical event names if multiple tables share an event_col
        merged: Dict[str, Dict[str, int]] = {}
        for row in event_counts:
            cur = merged.setdefault(row["event"], {"registrations": 0, "distinct_ids": 0})
            cur["registrations"] += row["registrations"]
            cur["distinct_ids"] += row["distinct_ids"]
        sorted_events = sorted(
            [
                {"event": k, "registrations": v["registrations"], "distinct_ids": v["distinct_ids"]}
                for k, v in merged.items()
            ],
            key=lambda x: -x["registrations"],
        )
        registrations_per_event = {
            "total_events": len(sorted_events),
            "total_registrations": sum(e["registrations"] for e in sorted_events),
            "total_distinct_ids": sum(e["distinct_ids"] for e in sorted_events),
            "events": sorted_events,
        }

    # 2. Registrations over time & Peak sign-up periods (only when date columns exist)
    meta_by_name = {m.name: m for m in tables_meta}
    date_records: List[pd.Timestamp] = []
    for ctx in contexts:
        tname = ctx["table"]
        df = dataframes[tname]
        dayfirst = bool(meta_by_name[tname].dayfirst) if tname in meta_by_name else False
        for c in schema["tables"].get(tname, []):
            if c["type"] == "date":
                parsed = pd.to_datetime(
                    df[c["column"]], errors="coerce", format="mixed", dayfirst=dayfirst
                ).dropna()
                date_records.extend(parsed.tolist())
                break

    registrations_over_time = None
    peak_periods = None
    if date_records:
        dt_series = pd.Series(date_records)
        span_days = max(0, (dt_series.max() - dt_series.min()).days)
        if span_days <= 60:
            granularity = "day"
            periods = dt_series.dt.strftime("%Y-%m-%d")
        elif span_days <= 365:
            granularity = "week"
            periods = dt_series.dt.to_period("W").apply(lambda p: p.start_time.strftime("%Y-%m-%d"))
        else:
            granularity = "month"
            periods = dt_series.dt.strftime("%Y-%m")

        vc_sorted = periods.value_counts().sort_index()
        vc_peak = periods.value_counts()
        registrations_over_time = {
            "granularity": granularity,
            "total_dated_registrations": int(len(dt_series)),
            "min_date": dt_series.min().strftime("%Y-%m-%d"),
            "max_date": dt_series.max().strftime("%Y-%m-%d"),
            "series": [{"period": str(k), "count": int(v)} for k, v in vc_sorted.items()],
        }
        peak_periods = {
            "granularity": granularity,
            "top_periods": [
                {"period": str(k), "count": int(v)} for k, v in vc_peak.head(5).items()
            ],
            "busiest_weekday": str(dt_series.dt.day_name().value_counts().index[0]),
        }

    # 3. Repeat attendees across events (by normalized email, falling back to student_id or phone)
    attendee_events: Dict[str, Set[str]] = defaultdict(set)
    attendee_kind: Optional[str] = None

    # Prefer email if present across contexts
    has_email = any(
        _find_cols_by_role(schema["tables"].get(ctx["table"], []), "email")
        for ctx in contexts
    )
    has_student_id = any(
        _find_cols_by_role(schema["tables"].get(ctx["table"], []), "student_id")
        for ctx in contexts
    )
    if has_email:
        attendee_kind = "email"
    elif has_student_id:
        attendee_kind = "student_id"

    if attendee_kind:
        for ctx in contexts:
            tname = ctx["table"]
            df = dataframes[tname]
            t_schema = schema["tables"].get(tname, [])
            cols = _find_cols_by_role(t_schema, attendee_kind)
            if not cols:
                continue
            col_name = cols[0]["column"]
            ev_col = ctx["event_col"]

            for idx, raw_key in df[col_name].items():
                key = _normalize_email(raw_key) if attendee_kind == "email" else _normalize_id(raw_key)
                if not key:
                    continue
                ev_label = (
                    str(df.at[idx, ev_col]).strip() if ev_col and pd.notna(df.at[idx, ev_col]) else tname
                )
                attendee_events[key].add(ev_label or tname)

    repeat_attendees = None
    total_distinct_events = (
        registrations_per_event["total_events"] if registrations_per_event else len(contexts)
    )
    if attendee_events and total_distinct_events >= 2:
        freq_hist = Counter(len(evs) for evs in attendee_events.values())
        repeat_items = [(k, sorted(evs)) for k, evs in attendee_events.items() if len(evs) >= 2]
        repeat_items.sort(key=lambda item: (-len(item[1]), item[0]))

        def _mask_key(val: str) -> str:
            if attendee_kind == "email":
                return mask_email(val)
            return f"{val[:3]}***{val[-2:]}" if len(val) > 5 else "***"

        repeat_attendees = {
            "matched_by": attendee_kind,
            "unique_attendees": len(attendee_events),
            "repeat_attendees": len(repeat_items),
            "repeat_rate_pct": round((len(repeat_items) / len(attendee_events)) * 100, 1),
            "max_events_attended": max((len(evs) for evs in attendee_events.values()), default=0),
            "event_count_distribution": [
                {"events_attended": k, "attendee_count": int(freq_hist[k])}
                for k in sorted(freq_hist.keys())
            ],
            "top_repeat_attendees": [
                {
                    "masked_id": _mask_key(k),
                    "event_count": len(evs),
                    "events": evs[:6],
                }
                for k, evs in repeat_items[:12]
            ],
        }

    # 4. College & Department split (College uses 5-stage org_resolver canonicals)
    dept_counts: Counter[str] = Counter()

    for ctx in contexts:
        tname = ctx["table"]
        df = dataframes[tname]
        t_schema = schema["tables"].get(tname, [])
        for col_meta in _find_cols_by_role(t_schema, "department"):
            for raw in df[col_meta["column"]].dropna().tolist():
                clean = re.sub(r"\s+", " ", str(raw).strip())
                if clean:
                    dept_counts[clean] += 1

    college_split = None
    college_counts_raw, usns_by_val = extract_college_and_usn_data(dataframes, schema, active_tables)
    if college_counts_raw:
        org_res = resolve_organizations(college_counts_raw, usns_by_val)
        # Apply optional legacy per-session alias overrides if provided
        canon_counts: Counter[str] = Counter()
        for item in org_res["items"]:
            if item["stage"] == "normalize" and item["confidence"] == 0.0:
                continue
            canon = college_aliases.get(item["original"], item["canonical"])
            canon = college_aliases.get(canon, canon)
            canon_counts[canon] += item["row_count"]
        total_college_rows = sum(canon_counts.values())
        if total_college_rows > 0:
            college_split = {
                "unique_colleges": len(canon_counts),
                "total_tagged_rows": total_college_rows,
                "unreviewed_count": org_res["summary"]["unreviewed_count"],
                "auto_merged_variants": org_res["summary"]["auto_merged_variants"],
                "top_colleges": [
                    {
                        "college": k,
                        "count": int(v),
                        "pct": round((v / total_college_rows) * 100, 1),
                    }
                    for k, v in canon_counts.most_common(12)
                ],
            }

    department_split = None
    if dept_counts:
        total_dept_rows = sum(dept_counts.values())
        department_split = {
            "unique_departments": len(dept_counts),
            "total_tagged_rows": total_dept_rows,
            "departments": [
                {
                    "department": k,
                    "count": int(v),
                    "pct": round((v / total_dept_rows) * 100, 1),
                }
                for k, v in dept_counts.most_common(12)
            ],
        }

    # 5. Attendance conversion (only when structured attendance column exists)
    attended_count = 0
    absent_count = 0
    other_att_count = 0
    for ctx in contexts:
        tname = ctx["table"]
        df = dataframes[tname]
        for col_meta in _find_cols_by_role(schema["tables"].get(tname, []), "attendance"):
            for raw in df[col_meta["column"]].dropna().tolist():
                s = str(raw).strip().lower()
                if not s:
                    continue
                if s in POSITIVE_ATTENDANCE:
                    attended_count += 1
                elif s in NEGATIVE_ATTENDANCE:
                    absent_count += 1
                else:
                    other_att_count += 1

    attendance_conversion = None
    att_known = attended_count + absent_count
    if att_known >= 2:
        attendance_conversion = {
            "attended": attended_count,
            "absent": absent_count,
            "other": other_att_count,
            "total_marked": att_known + other_att_count,
            "attendance_rate_pct": round((attended_count / att_known) * 100, 1),
        }

    # 6. Payment conversion (only when structured payment status or amount column exists)
    paid_count = 0
    unpaid_count = 0
    total_revenue = 0.0
    has_revenue = False
    for ctx in contexts:
        tname = ctx["table"]
        df = dataframes[tname]
        t_schema = schema["tables"].get(tname, [])
        for col_meta in _find_cols_by_role(t_schema, "payment_status"):
            for raw in df[col_meta["column"]].dropna().tolist():
                s = str(raw).strip().lower()
                if not s:
                    continue
                if s in POSITIVE_PAYMENT:
                    paid_count += 1
                elif s in NEGATIVE_PAYMENT:
                    unpaid_count += 1
        for col_meta in _find_cols_by_role(t_schema, "payment_amount"):
            nums = pd.to_numeric(
                df[col_meta["column"]].dropna().astype(str).str.replace(r"[,$₹€£\s]", "", regex=True),
                errors="coerce",
            ).dropna()
            if not nums.empty:
                has_revenue = True
                total_revenue += float(nums.sum())
                if paid_count == 0 and unpaid_count == 0:
                    paid_count += int((nums > 0).sum())
                    unpaid_count += int((nums <= 0).sum())

    payment_conversion = None
    pay_total = paid_count + unpaid_count
    if pay_total >= 2:
        payment_conversion = {
            "paid": paid_count,
            "unpaid": unpaid_count,
            "total_records": pay_total,
            "conversion_rate_pct": round((paid_count / pay_total) * 100, 1),
            "total_revenue": round(total_revenue, 2) if has_revenue else None,
        }

    supported_panels = [
        name
        for name, val in [
            ("registrations_per_event", registrations_per_event),
            ("registrations_over_time", registrations_over_time),
            ("peak_periods", peak_periods),
            ("repeat_attendees", repeat_attendees),
            ("college_split", college_split),
            ("department_split", department_split),
            ("attendance_conversion", attendance_conversion),
            ("payment_conversion", payment_conversion),
        ]
        if val is not None
    ]

    return {
        "is_event_dataset": bool(supported_panels),
        "supported_panels": supported_panels,
        "excluded_rollups": sorted(excluded_rollups),
        "registrations_per_event": registrations_per_event,
        "registrations_over_time": registrations_over_time,
        "peak_periods": peak_periods,
        "repeat_attendees": repeat_attendees,
        "college_split": college_split,
        "department_split": department_split,
        "attendance_conversion": attendance_conversion,
        "payment_conversion": payment_conversion,
    }

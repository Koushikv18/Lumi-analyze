"""Automatic schema classification and cross-table relationship inference."""

from __future__ import annotations

import datetime
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Literal, Optional, Set, Tuple

import pandas as pd

ColumnClass = Literal["id", "date", "category", "number", "text", "personal_data"]
PiiSubtype = Optional[Literal["email", "phone", "name", "other"]]

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
CODE_ID_RE = re.compile(r"^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9][A-Za-z0-9_\-]{2,28}$")
USN_PATTERN_RE = re.compile(r"^[0-9][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{2,4}$")
DATE_SEPARATOR_RE = re.compile(r"[-/:.T]|[A-Za-z]{3,}")
ISBN_HYPHEN_RE = re.compile(r"^(?:97[89][\- ]?)?\d[\d\- ]{8,15}[\dXx]$")

PHONE_HEADER_TOKENS = {"phone", "mobile", "cell", "tel", "telephone", "whatsapp", "fax", "contact"}
NON_PHONE_NUMBER_TOKENS = {
    "isbn",
    "ean",
    "upc",
    "gtin",
    "asin",
    "issn",
    "order",
    "invoice",
    "tracking",
    "awb",
    "shipment",
    "barcode",
    "serial",
    "account",
    "acct",
    "card",
    "zip",
    "postal",
    "pin",
    "code",
    "sku",
    "id",
    "usn",
    "roll",
    "reg",
    "salary",
    "price",
    "amount",
    "revenue",
    "budget",
    "population",
    "year",
    "timestamp",
    "epoch",
    "qty",
    "quantity",
    "reference",
    "ref",
    "book",
    "number",
}

CATEGORY_HEADER_TOKENS = {
    "college",
    "institution",
    "university",
    "school",
    "department",
    "dept",
    "branch",
    "track",
    "event",
    "category",
    "status",
    "payment",
    "paid",
    "attendance",
    "present",
    "city",
    "state",
    "country",
    "region",
    "gender",
    "tier",
    "plan",
    "role",
    "type",
    "grade",
    "section",
    "club",
    "mode",
    "channel",
    "source",
}

PERSON_NAME_TOKENS = {
    "name",
    "participant",
    "paerticipant",
    "participate",
    "attendee",
    "student",
    "lead",
    "member",
    "customer",
    "client",
    "employee",
    "staff",
    "patient",
    "doctor",
    "user",
    "full_name",
    "first_name",
    "last_name",
}

NON_PERSON_NAME_MODIFIERS = {
    "college",
    "institution",
    "university",
    "school",
    "company",
    "org",
    "organization",
    "event",
    "product",
    "item",
    "course",
    "department",
    "dept",
    "track",
    "city",
    "country",
    "file",
    "table",
    "sheet",
    "team",
}

ID_HEADER_TOKENS = {
    "id",
    "usn",
    "sku",
    "code",
    "uuid",
    "guid",
    "roll",
    "reg_no",
    "registration_no",
    "ticket",
    "key",
    "isbn",
    "ean",
    "upc",
    "gtin",
    "asin",
    "issn",
    "order",
    "tracking",
    "barcode",
    "serial",
}


def _header_tokens(col_name: str) -> List[str]:
    return [t for t in re.split(r"[^a-z0-9]+", col_name.lower()) if t]


def _is_email_series(samples: List[Any], col_lower: str) -> bool:
    if not samples:
        return False
    hits = sum(1 for v in samples if isinstance(v, str) and EMAIL_RE.match(v.strip()))
    at_hits = sum(1 for v in samples if isinstance(v, str) and "@" in v)
    ratio = hits / len(samples)
    if ratio >= 0.50:
        return True
    if ("email" in col_lower or "e-mail" in col_lower) and (at_hits / len(samples)) >= 0.05:
        return True
    return False


def _looks_like_isbn(s: str) -> bool:
    clean = re.sub(r"[\s\-]", "", s.strip())
    if len(clean) == 13 and clean.isdigit() and clean.startswith(("978", "979")):
        total = sum(int(ch) * (1 if i % 2 == 0 else 3) for i, ch in enumerate(clean[:12]))
        check = (10 - (total % 10)) % 10
        return check == int(clean[12])
    if len(clean) == 10 and re.fullmatch(r"\d{9}[\dXx]", clean):
        total = sum((10 - i) * (10 if ch.upper() == "X" else int(ch)) for i, ch in enumerate(clean))
        return total % 11 == 0
    return False


def _is_phone_series(samples: List[Any], col_lower: str) -> bool:
    if not samples:
        return False
    tokens = set(_header_tokens(col_lower))
    has_phone_header = bool(tokens & PHONE_HEADER_TOKENS)
    if (tokens & NON_PHONE_NUMBER_TOKENS) and not has_phone_header:
        return False

    # Reject ISBN-10 / ISBN-13 columns when header is not explicitly a phone column
    if not has_phone_header:
        isbn_hits = (
            0
            if (tokens & PHONE_HEADER_TOKENS)
            else sum(1 for v in samples if _looks_like_isbn(str(v)))
        )
        if (isbn_hits / len(samples)) >= 0.3:
            return False

    phone_hits = 0
    punct_phone_hits = 0
    plain_ints: List[int] = []
    for v in samples:
        s = str(v).strip()
        if s.endswith(".0") and s[:-2].isdigit():
            s = s[:-2]
        digits = re.sub(r"[\s\-\+\(\).]", "", s)
        if re.fullmatch(r"\d{7,15}", digits):
            phone_hits += 1
            if s.startswith("+") or ("(" in s and ")" in s):
                punct_phone_hits += 1
            elif digits.isdigit():
                plain_ints.append(int(digits))

    ratio = phone_hits / len(samples)
    if has_phone_header and ratio >= 0.4:
        return True

    # Reject monotonically sequential long integers (e.g. order numbers, invoice IDs)
    if len(plain_ints) >= 3:
        sorted_ints = sorted(set(plain_ints))
        if len(sorted_ints) >= 3:
            diffs = [sorted_ints[i + 1] - sorted_ints[i] for i in range(len(sorted_ints) - 1)]
            if sum(1 for d in diffs if d == 1) / len(diffs) >= 0.5:
                return False

    # Without an explicit phone header, require explicit phone formatting (+ or parentheses)
    # OR exact 10-digit numbers in generic unnamed columns (e.g. "Column 5")
    if (punct_phone_hits / len(samples)) >= 0.6:
        return True
    is_generic_col = col_lower.startswith(("column ", "col_", "unnamed"))
    if is_generic_col:
        ten_digit_hits = sum(
            1
            for v in samples
            if re.fullmatch(r"\d{10}", re.sub(r"[\s\-\+\(\).]", "", str(v).strip().removesuffix(".0")))
        )
        if (ten_digit_hits / len(samples)) >= 0.75:
            return True
    return False


def _is_date_series(series: pd.Series, samples: List[Any], col_lower: str, dayfirst: bool = False) -> bool:
    if pd.api.types.is_datetime64_any_dtype(series):
        return True
    if not samples:
        return False
    if any(isinstance(v, (datetime.date, datetime.datetime)) for v in samples):
        hits = sum(1 for v in samples if isinstance(v, (datetime.date, datetime.datetime)))
        if hits / len(samples) >= 0.6:
            return True

    # Avoid parsing pure numbers as dates unless explicitly formatted with separators
    str_samples = [str(v).strip() for v in samples if not isinstance(v, (int, float))]
    if len(str_samples) < max(1, int(len(samples) * 0.6)):
        return False
    sep_samples = [s for s in str_samples if DATE_SEPARATOR_RE.search(s) and "@" not in s]
    if len(sep_samples) < max(1, int(len(samples) * 0.6)):
        return False

    try:
        parsed = pd.to_datetime(
            pd.Series(sep_samples[:100]), errors="coerce", format="mixed", dayfirst=dayfirst
        )
    except Exception:
        return False
    valid = parsed.dropna()
    if len(valid) / len(sep_samples[:100]) >= 0.75:
        # Sanity check year range
        years = valid.dt.year
        if ((years >= 1970) & (years <= 2100)).mean() >= 0.85:
            return True
    if any(k in col_lower for k in ("date", "timestamp", "created_at", "updated_at", "registered_at")):
        if len(valid) / max(1, len(sep_samples[:100])) >= 0.4:
            return True
    return False


def _is_numeric_series(series: pd.Series, samples: List[Any]) -> bool:
    if pd.api.types.is_bool_dtype(series):
        return False
    if pd.api.types.is_numeric_dtype(series):
        return True
    if not samples:
        return False
    num_hits = 0
    for v in samples:
        s = re.sub(r"[,$₹€£%\s]", "", str(v).strip())
        if not s:
            continue
        try:
            float(s)
            num_hits += 1
        except ValueError:
            pass
    return (num_hits / len(samples)) >= 0.85


def _infer_semantic_role(col_name: str, col_class: ColumnClass, pii_subtype: PiiSubtype, samples: List[Any]) -> Optional[str]:
    low = col_name.lower()
    tokens = set(_header_tokens(col_name))
    if pii_subtype == "email":
        return "email"
    if pii_subtype == "phone":
        return "phone"
    if pii_subtype == "name":
        return "person_name"
    if "usn" in tokens or "roll" in tokens or ("student" in tokens and col_class == "id"):
        return "student_id"
    if col_class == "id" and samples:
        usn_hits = sum(1 for v in samples if isinstance(v, str) and USN_PATTERN_RE.match(v.strip()))
        if (usn_hits / len(samples)) >= 0.55:
            return "student_id"
    if any(k in low for k in ("college", "institution", "university", "school")):
        return "college"
    if any(k in low for k in ("department", "dept", "branch", "faculty")):
        return "department"
    if "track" in tokens:
        return "track"
    if ("event" in tokens or "events" in tokens) and col_class == "category":
        return "event_name"
    if any(k in low for k in ("attend", "present", "check_in", "checkin")):
        return "attendance"
    if any(k in low for k in ("pay", "paid", "payment", "fee", "invoice")):
        return "payment_status" if col_class in ("category", "text") else "payment_amount"
    if col_class == "date":
        return "timestamp"
    if col_class == "id":
        return "identifier"
    return None


def classify_column(
    series: pd.Series, col_name: str, row_count: int, dayfirst: bool = False
) -> Dict[str, Any]:
    """Classify a single column into ID, date, category, number, text, or personal_data."""
    non_null = series.dropna()
    non_null_count = int(len(non_null))
    missing_count = int(row_count - non_null_count)
    unique_count = int(non_null.astype(str).str.strip().nunique()) if non_null_count else 0
    unique_ratio = (unique_count / non_null_count) if non_null_count else 0.0

    samples = non_null.iloc[:250].tolist()
    col_lower = col_name.lower().strip()
    tokens = set(_header_tokens(col_name))

    col_class: ColumnClass = "text"
    pii_subtype: PiiSubtype = None
    confidence = 0.75

    # 1. Personal Data: Email / Phone / Person Name
    if _is_email_series(samples, col_lower):
        col_class = "personal_data"
        pii_subtype = "email"
        confidence = 0.98
    elif _is_phone_series(samples, col_lower):
        col_class = "personal_data"
        pii_subtype = "phone"
        confidence = 0.95
    elif (
        (tokens & PERSON_NAME_TOKENS)
        and not (tokens & NON_PERSON_NAME_MODIFIERS)
        and "id" not in tokens
        and non_null_count > 0
        and (unique_ratio >= 0.25 or unique_count >= 5 or non_null_count <= 5)
    ) or (
        # e.g. "Team Lead Name" -> has "team" and "name", still a person's name!
        "name" in tokens
        and any(t in tokens for t in ("lead", "participant", "participants", "participate", "student", "attendee", "first", "last", "full"))
    ):
        col_class = "personal_data"
        pii_subtype = "name"
        confidence = 0.90
    elif tokens & {"ssn", "aadhaar", "passport", "address", "dob"}:
        col_class = "personal_data"
        pii_subtype = "other"
        confidence = 0.88
    # 2. Date / Timestamp
    elif _is_date_series(series, samples, col_lower, dayfirst=dayfirst):
        col_class = "date"
        confidence = 0.94
    # 3. ID columns (alphanumeric codes, explicit ID headers, ISBNs, order numbers, or USNs)
    else:
        code_hits = sum(
            1 for v in samples if isinstance(v, str) and CODE_ID_RE.match(v.strip().split()[0])
        )
        code_ratio = (code_hits / len(samples)) if samples else 0.0
        isbn_hits = (
            0
            if (tokens & PHONE_HEADER_TOKENS)
            else sum(1 for v in samples if _looks_like_isbn(str(v)))
        )
        has_id_header = (
            bool(tokens & ID_HEADER_TOKENS)
            or col_lower.endswith("_id")
            or col_lower.endswith(" id")
            or col_lower.endswith("_no")
            or col_lower.endswith("_number")
        ) and not (tokens & {"amount", "price", "total", "revenue", "qty", "quantity", "phone", "mobile"})
        is_num = _is_numeric_series(series, samples)

        if (isbn_hits / max(1, len(samples))) >= 0.5 and non_null_count > 0:
            col_class = "id"
            confidence = 0.95
        elif has_id_header and non_null_count > 0 and (
            not is_num or unique_ratio >= 0.75 or bool(tokens & {"id", "order", "isbn", "sku", "tracking"})
        ):
            col_class = "id"
            confidence = 0.94
        elif code_ratio >= 0.65 and non_null_count > 0 and (unique_ratio >= 0.35 or non_null_count <= 20):
            col_class = "id"
            confidence = 0.90
        elif is_num:
            col_class = "number"
            confidence = 0.95
        else:
            # Category vs Text
            avg_len = (
                sum(len(str(v).strip()) for v in samples) / len(samples) if samples else 0.0
            )
            has_cat_header = bool(tokens & CATEGORY_HEADER_TOKENS)
            sample_lowers = {str(v).strip().lower() for v in samples}
            bool_vocab = {"true", "false", "yes", "no", "y", "n", "0", "1", "paid", "unpaid", "present", "absent"}
            is_bool_like = pd.api.types.is_bool_dtype(series) or (
                sample_lowers <= bool_vocab and non_null_count >= 1
            )
            has_repeats = unique_count < non_null_count
            if (
                is_bool_like
                or (has_cat_header and avg_len <= 90)
                or (has_repeats and unique_count <= 40 and avg_len <= 60)
                or (unique_ratio <= 0.35 and unique_count <= 200 and avg_len <= 70)
            ):
                col_class = "category"
                confidence = 0.88 if has_cat_header or unique_count <= 30 else 0.78
            else:
                col_class = "text"
                confidence = 0.78

    semantic_role = _infer_semantic_role(col_name, col_class, pii_subtype, samples)
    return {
        "column": col_name,
        "type": col_class,
        "pii_subtype": pii_subtype,
        "semantic_role": semantic_role,
        "confidence": round(confidence, 2),
        "non_null_count": non_null_count,
        "missing_count": missing_count,
        "missing_pct": round((missing_count / row_count) * 100, 1) if row_count else 0.0,
        "unique_count": unique_count,
        "mask_by_default": pii_subtype in {"email", "phone", "name", "other"} or semantic_role == "student_id",
    }


def _normalized_value_set(series: pd.Series, col_type: str, pii_subtype: PiiSubtype) -> Set[str]:
    vals = set()
    for v in series.dropna().tolist():
        s = str(v).strip()
        if not s:
            continue
        if pii_subtype == "email" or col_type == "id":
            s = re.sub(r"\s+", "", s).lower()
            # Ignore placeholder text or non-email tokens in email columns
            if pii_subtype == "email" and "@" not in s:
                continue
        elif pii_subtype == "phone":
            s = re.sub(r"\D", "", s.removesuffix(".0"))
            if len(s) < 7:
                continue
        else:
            s = s.lower()
        vals.add(s)
    return vals


def infer_schema_and_relationships(
    dataframes: Dict[str, pd.DataFrame],
    override: Optional[Dict[str, Any]] = None,
    tables_meta: Optional[List[Any]] = None,
    declared_foreign_keys: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Detect column schemas for all tables and resolve declared or inferred relationships."""
    override = override or {}
    col_overrides: Dict[str, Dict[str, Any]] = override.get("columns", {})
    rollup_overrides: Dict[str, bool] = override.get("rollup_tables", {})
    ignored_rels: Set[str] = set(override.get("ignored_relationships", []))
    custom_rels: List[Dict[str, Any]] = override.get("custom_relationships", [])
    declared_foreign_keys = declared_foreign_keys or []

    meta_by_name = {m.name: m for m in (tables_meta or [])}
    table_objects: Dict[str, Dict[str, Any]] = {}
    tables_schema: Dict[str, List[Dict[str, Any]]] = {}
    value_sets: Dict[Tuple[str, str], Set[str]] = {}

    for tname, df in dataframes.items():
        tmeta = meta_by_name.get(tname)
        declared_pks = set(getattr(tmeta, "primary_keys", []) or [])
        dayfirst = bool(getattr(tmeta, "dayfirst", False))
        table_objects[tname] = {
            "object_type": getattr(tmeta, "object_type", "table"),
            "primary_keys": list(getattr(tmeta, "primary_keys", []) or []),
            "dayfirst": dayfirst,
        }

        cols_meta: List[Dict[str, Any]] = []
        t_over = col_overrides.get(tname, {})
        for col in df.columns:
            col_str = str(col)
            meta = classify_column(df[col], col_str, len(df), dayfirst=dayfirst)
            is_pk = col_str in declared_pks
            meta["is_primary_key"] = is_pk
            meta["key_source"] = "declared" if is_pk else None
            if is_pk and meta["type"] not in {"personal_data", "date"}:
                meta["type"] = "id"
                meta["confidence"] = 1.0

            if col_str in t_over:
                ov = t_over[col_str]
                if "type" in ov and ov["type"] in {"id", "date", "category", "number", "text", "personal_data"}:
                    meta["type"] = ov["type"]
                    meta["overridden"] = True
                if "mask_by_default" in ov:
                    meta["mask_by_default"] = bool(ov["mask_by_default"])
                if "semantic_role" in ov:
                    meta["semantic_role"] = ov["semantic_role"]
            else:
                meta["overridden"] = False
            cols_meta.append(meta)

            # Collect candidate key sets for relationship detection
            if meta["type"] == "id" or meta["pii_subtype"] in {"email", "phone"}:
                vset = _normalized_value_set(df[col], meta["type"], meta["pii_subtype"])
                if len(vset) >= 1:
                    value_sets[(tname, col_str)] = vset
        tables_schema[tname] = cols_meta

    relationships: List[Dict[str, Any]] = []
    rollup_tables: Dict[str, Dict[str, Any]] = {}
    relationship_source = "declared" if declared_foreign_keys else "inferred"

    if declared_foreign_keys:
        # Use declared database metadata first; skip heuristic FK guessing
        for fk in declared_foreign_keys:
            child_t, child_c = fk["from_table"], fk["from_column"]
            parent_t, parent_c = fk["to_table"], fk["to_column"]
            rel_id = f"declared_fk::{child_t}.{child_c}->{parent_t}.{parent_c}"
            if rel_id in ignored_rels:
                continue
            overlap_cnt = 0
            if child_t in dataframes and parent_t in dataframes:
                if child_c in dataframes[child_t].columns and parent_c in dataframes[parent_t].columns:
                    c_vals = _normalized_value_set(dataframes[child_t][child_c], "id", None)
                    p_vals = _normalized_value_set(dataframes[parent_t][parent_c], "id", None)
                    overlap_cnt = len(c_vals & p_vals)
            relationships.append({
                "id": rel_id,
                "type": "foreign_key",
                "source": "declared",
                "from_table": child_t,
                "from_column": child_c,
                "to_table": parent_t,
                "to_column": parent_c,
                "overlap_count": overlap_cnt,
                "confidence": 1.0,
                "description": (
                    f"Declared foreign key: '{child_t}.{child_c}' -> '{parent_t}.{parent_c}' "
                    f"({overlap_cnt} matching keys)."
                ),
            })

    table_names = list(dataframes.keys())
    if len(table_names) > 1 and not declared_foreign_keys:
        # 1. Detect rollup/subset tables (a table whose entity keys are >=70% covered across >=2 other tables)
        for candidate in table_names:
            cand_cols = [
                m for m in tables_schema[candidate]
                if (m["pii_subtype"] in {"email", "phone"} or m["type"] == "id")
                and (candidate, m["column"]) in value_sets
                and len(value_sets[(candidate, m["column"])]) >= 5
            ]
            # Evaluate each candidate key column and find rollup matches
            qualifying_cols: List[Dict[str, Any]] = []
            for primary_col in cand_cols:
                cand_set = value_sets[(candidate, primary_col["column"])]
                matching_sources: List[str] = []
                covered: Set[str] = set()
                for other in table_names:
                    if other == candidate:
                        continue
                    for om in tables_schema[other]:
                        if (other, om["column"]) not in value_sets:
                            continue
                        if (primary_col["pii_subtype"] == "email") != (om["pii_subtype"] == "email"):
                            continue
                        if (primary_col["pii_subtype"] == "phone") != (om["pii_subtype"] == "phone"):
                            continue
                        overlap = cand_set & value_sets[(other, om["column"])]
                        if len(overlap) >= 2:
                            matching_sources.append(other)
                            covered |= overlap
                            break

                coverage = len(covered) / len(cand_set)
                total_source_rows = sum(len(dataframes[s]) for s in matching_sources)
                if (
                    matching_sources
                    and coverage >= 0.70
                    and len(dataframes[candidate]) < total_source_rows
                ):
                    qualifying_cols.append({
                        "score": len(matching_sources) * coverage,
                        "primary_col": primary_col,
                        "cand_set": cand_set,
                        "covered": covered,
                        "coverage": coverage,
                        "matching_sources": matching_sources,
                    })

            # Accept as rollup if either >=2 source tables match OR >=2 distinct key columns match (>=80% coverage)
            best_rollup: Optional[Dict[str, Any]] = None
            multi_src = [q for q in qualifying_cols if len(q["matching_sources"]) >= 2]
            if multi_src:
                best_rollup = max(multi_src, key=lambda q: q["score"])
            elif len(qualifying_cols) >= 2 and any(q["coverage"] >= 0.80 for q in qualifying_cols):
                best_rollup = max(qualifying_cols, key=lambda q: q["coverage"])

            if best_rollup is not None:
                primary_col = best_rollup["primary_col"]
                cand_set = best_rollup["cand_set"]
                covered = best_rollup["covered"]
                coverage = best_rollup["coverage"]
                matching_sources = best_rollup["matching_sources"]
                is_excluded = rollup_overrides.get(candidate, True)
                rollup_tables[candidate] = {
                    "table": candidate,
                    "key_column": primary_col["column"],
                    "coverage_pct": round(coverage * 100, 1),
                    "matched_count": len(covered),
                    "total_keys": len(cand_set),
                    "source_tables": matching_sources,
                    "exclude_from_totals": is_excluded,
                }
                rel_id = f"rollup::{candidate}"
                if rel_id not in ignored_rels:
                    relationships.append({
                        "id": rel_id,
                        "type": "rollup_subset",
                        "from_table": candidate,
                        "from_column": primary_col["column"],
                        "to_table": f"{len(matching_sources)} other tables",
                        "to_column": primary_col["column"],
                        "overlap_count": len(covered),
                        "confidence": round(coverage, 2),
                        "description": (
                            f"'{candidate}' overlaps {len(covered)}/{len(cand_set)} ({round(coverage*100, 1)}%) "
                            f"records across {len(matching_sources)} tables — detected as a rollup/subset table."
                        ),
                    })

        # 2. Detect pairwise foreign-key & shared-entity relationships
        fk_candidates: List[Dict[str, Any]] = []
        shared_summary: Dict[str, Dict[str, Any]] = {}

        for i, ta in enumerate(table_names):
            for tb in table_names[i + 1 :]:
                for ma in tables_schema[ta]:
                    key_a = (ta, ma["column"])
                    if key_a not in value_sets:
                        continue
                    set_a = value_sets[key_a]
                    for mb in tables_schema[tb]:
                        key_b = (tb, mb["column"])
                        if key_b not in value_sets:
                            continue
                        # Avoid pairing email with numeric ID unless exact match
                        if (ma["pii_subtype"] == "email") != (mb["pii_subtype"] == "email"):
                            continue
                        set_b = value_sets[key_b]
                        overlap = set_a & set_b
                        if len(overlap) < 2:
                            continue

                        min_len = min(len(set_a), len(set_b))
                        containment = len(overlap) / min_len
                        uniq_a = ma["unique_count"] / max(1, ma["non_null_count"])
                        uniq_b = mb["unique_count"] / max(1, mb["non_null_count"])

                        # Foreign key: one side is nearly unique (>=0.85) and the other side maps heavily into it (>=0.5)
                        # Only classify as FK if NOT both email/participant tables with small overlap
                        if containment >= 0.50 and (uniq_a >= 0.85 or uniq_b >= 0.85) and (
                            ta not in rollup_tables and tb not in rollup_tables
                        ):
                            # Direction: child -> parent (parent has higher uniqueness or fewer nulls / primary key look)
                            if uniq_a >= uniq_b and len(set_a) >= len(overlap):
                                parent_t, parent_c, child_t, child_c = ta, ma["column"], tb, mb["column"]
                            else:
                                parent_t, parent_c, child_t, child_c = tb, mb["column"], ta, ma["column"]
                            rel_id = f"fk::{child_t}.{child_c}->{parent_t}.{parent_c}"
                            if rel_id not in ignored_rels:
                                fk_candidates.append({
                                    "id": rel_id,
                                    "type": "foreign_key",
                                    "source": "inferred",
                                    "from_table": child_t,
                                    "from_column": child_c,
                                    "to_table": parent_t,
                                    "to_column": parent_c,
                                    "overlap_count": len(overlap),
                                    "confidence": round(containment, 2),
                                    "description": f"'{child_t}.{child_c}' references '{parent_t}.{parent_c}' ({len(overlap)} shared keys, {round(containment*100, 1)}% match).",
                                })
                        elif ta not in rollup_tables and tb not in rollup_tables:
                            # Cross-table shared entity (e.g. repeat attendee across events)
                            bucket_key = ma["semantic_role"] or ma["pii_subtype"] or ma["column"].lower()
                            entry = shared_summary.setdefault(
                                bucket_key,
                                {"tables": set(), "pair_links": [], "shared_values": set(), "role": bucket_key},
                            )
                            entry["tables"].add(ta)
                            entry["tables"].add(tb)
                            entry["shared_values"] |= overlap
                            entry["pair_links"].append((ta, ma["column"], tb, mb["column"], len(overlap)))

        # Deduplicate & add FKs (prefer non-redundant links)
        seen_rel_ids: Set[str] = {r["id"] for r in relationships}
        for fk in sorted(fk_candidates, key=lambda x: (-x["confidence"], -x["overlap_count"])):
            if fk["id"] not in seen_rel_ids:
                seen_rel_ids.add(fk["id"])
                relationships.append(fk)

        # Summarize shared-entity networks cleanly + top links
        for role, info in shared_summary.items():
            if len(info["tables"]) >= 2 and info["shared_values"]:
                rel_id = f"shared::{role}"
                if rel_id not in ignored_rels:
                    top_pairs = sorted(info["pair_links"], key=lambda p: -p[4])[:3]
                    sample_desc = ", ".join(f"{p[0]} ↔ {p[2]} ({p[4]})" for p in top_pairs)
                    relationships.append({
                        "id": rel_id,
                        "type": "shared_entity",
                        "source": "inferred",
                        "from_table": f"{len(info['tables'])} tables",
                        "from_column": role,
                        "to_table": f"{len(info['tables'])} tables",
                        "to_column": role,
                        "overlap_count": len(info["shared_values"]),
                        "confidence": 0.9,
                        "description": (
                            f"Shared '{role}' links {len(info['shared_values'])} entities across "
                            f"{len(info['tables'])} tables (top overlaps: {sample_desc})."
                        ),
                    })

    # Append user-defined custom relationships
    for idx, cr in enumerate(custom_rels):
        rel_id = cr.get("id") or f"custom::{idx}"
        if rel_id not in ignored_rels:
            relationships.append({
                "id": rel_id,
                "type": cr.get("type", "foreign_key"),
                "from_table": cr["from_table"],
                "from_column": cr["from_column"],
                "to_table": cr["to_table"],
                "to_column": cr["to_column"],
                "overlap_count": cr.get("overlap_count", 0),
                "confidence": 1.0,
                "description": f"User-defined link: '{cr['from_table']}.{cr['from_column']}' → '{cr['to_table']}.{cr['to_column']}'.",
                "user_defined": True,
            })

    return {
        "tables": tables_schema,
        "table_objects": table_objects,
        "relationship_source": relationship_source,
        "relationships": relationships,
        "rollup_tables": list(rollup_tables.values()),
    }

"""5-stage organization/college name resolver with YAML aliases, acronym disambiguation, guarded fuzzy matching, and USN evidence."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional, Set, Tuple

import pandas as pd
import yaml
from rapidfuzz import fuzz

from .config import BASE_DIR
from .security import mask_email

DEFAULT_ALIASES_PATH = BASE_DIR / "config" / "aliases.yaml"

STOPWORDS = {"of", "and", "the", "for", "in", "at", "on", "to"}

DISTINGUISHING_WORDS = {
    "institute",
    "college",
    "academy",
    "university",
    "school",
    "polytechnic",
    "campus",
    "center",
    "centre",
}

ABBREVIATION_MAP = {
    "inst": "institute",
    "instn": "institute",
    "institution": "institute",
    "institutions": "institute",
    "tech": "technology",
    "techl": "technology",
    "technological": "technology",
    "engg": "engineering",
    "eng": "engineering",
    "coll": "college",
    "collage": "college",
    "univ": "university",
    "mgmt": "management",
    "mgt": "management",
    "sci": "science",
    "acad": "academy",
}

CITY_ALIASES = {
    "bangalore": "Bengaluru",
    "bengaluru": "Bengaluru",
    "banglore": "Bengaluru",
    "bengalore": "Bengaluru",
    "bengalor": "Bengaluru",
    "kumbalagodu": "Bengaluru",
    "mysore": "Mysuru",
    "mysuru": "Mysuru",
    "shivamogga": "Shivamogga",
    "shimoga": "Shivamogga",
    "mangalore": "Mangaluru",
    "mangaluru": "Mangaluru",
    "belgaum": "Belagavi",
    "belagavi": "Belagavi",
    "hubli": "Hubballi",
    "hubballi": "Hubballi",
    "tumkur": "Tumakuru",
    "tumakuru": "Tumakuru",
    "chikmagalur": "Chikkamagaluru",
    "chikkamagaluru": "Chikkamagaluru",
    "bagalkot": "Bagalkot",
    "bagalkote": "Bagalkot",
    "bantakal": "Bantakal",
    "coimbatore": "Coimbatore",
    "hyderabad": "Hyderabad",
    "chennai": "Chennai",
    "pune": "Pune",
    "mumbai": "Mumbai",
    "delhi": "Delhi",
    "abu dhabi": "Abu Dhabi",
}

INVALID_EXACT_VALUES = {
    "",
    "na",
    "n/a",
    "none",
    "null",
    "nil",
    "nan",
    "-",
    "--",
    "---",
    ".",
    "unknown",
    "college name",
    "college",
    "other",
    "others",
}

USN_PREFIX_RE = re.compile(r"^([0-9][A-Za-z]{2})\d{2}[A-Za-z]{2,3}\d{2,4}$")


@dataclass
class NormalizedOrg:
    raw: str
    clean_raw: str
    core_norm: str
    extracted_city: Optional[str]
    inline_acronym: Optional[str]
    distinguishing_words: frozenset[str]
    is_invalid: bool = False
    invalid_reason: Optional[str] = None


def _collapse_spaced_initials(text: str) -> str:
    """Collapse dotted or space-separated single letters: 'R.N.S' = 'R N S' = 'RNS'."""
    # Strip dots from dotted single initials like 'R.N.S.', 'P. A', 'S.G.Balekundri'
    s = re.sub(r"\b([A-Za-z])\.(?=\s*[A-Za-z])", r"\1 ", text)
    s = re.sub(r"\b([A-Za-z])\.(?=\s|$)", r"\1", s)
    # Collapse 2+ consecutive single letters separated by spaces: 'R N S' -> 'RNS', 'P A' -> 'PA'
    tokens = s.split()
    out: List[str] = []
    i = 0
    while i < len(tokens):
        if len(tokens[i]) == 1 and tokens[i].isalpha():
            run = [tokens[i]]
            j = i + 1
            while j < len(tokens) and len(tokens[j]) == 1 and tokens[j].isalpha():
                run.append(tokens[j])
                j += 1
            if len(run) >= 2:
                out.append("".join(run))
                i = j
                continue
        out.append(tokens[i])
        i += 1
    return " ".join(out)


def normalize_org_name(raw_value: Any) -> NormalizedOrg:
    """Step 1: Normalize case, punctuation, spacing, initials, abbreviations, and trailing city."""
    raw_str = "" if raw_value is None else str(raw_value)
    clean_raw = re.sub(r"\s+", " ", raw_str.strip())

    # Guard invalid / blank / numeric / email / placeholder strings
    if not clean_raw:
        return NormalizedOrg(raw_str, clean_raw, "", None, None, frozenset(), True, "Blank value")
    if "@" in clean_raw:
        return NormalizedOrg(
            raw_str, mask_email(clean_raw), "", None, None, frozenset(), True, "Email in organization field"
        )
    low_check = clean_raw.lower()
    if low_check in INVALID_EXACT_VALUES or low_check.startswith("same as participant"):
        return NormalizedOrg(raw_str, clean_raw, "", None, None, frozenset(), True, "Placeholder or NA")
    if re.fullmatch(r"[\d\s.,\-]+", clean_raw):
        return NormalizedOrg(raw_str, clean_raw, "", None, None, frozenset(), True, "Numeric / punctuation only")

    # Extract parenthetical inline acronym like (RNSIT), (DSCE), (PACE)
    inline_acronym: Optional[str] = None
    work = clean_raw

    def _extract_paren(m: re.Match[str]) -> str:
        nonlocal inline_acronym
        inner = m.group(1).strip()
        if 2 <= len(inner) <= 10 and inner.replace("&", "").isalnum() and inner.lower() != "autonomous":
            inline_acronym = inner.upper()
        return " "

    work = re.sub(r"\(([^)]+)\)", _extract_paren, work)
    # Strip trailing state/status tags like '- KA', '- out'
    work = re.sub(r"\s*-\s*(?:ka|out)\s*$", "", work, flags=re.IGNORECASE)

    # Collapse dotted/spaced initials BEFORE punctuation removal
    work = _collapse_spaced_initials(work)
    # Replace '&' with ' and ' and punctuation with spaces
    work = work.replace("&", " and ")
    work = re.sub(r"[,.;:/\-_]+", " ", work)
    work = re.sub(r"\s+", " ", work).strip().lower()

    # Expand abbreviations token by token
    tokens = work.split()
    expanded: List[str] = []
    for tok in tokens:
        expanded.append(ABBREVIATION_MAP.get(tok, tok))

    # Separate trailing city suffix (only if >= 2 non-city words remain before it!)
    extracted_city: Optional[str] = None
    if len(expanded) >= 3:
        last_two = " ".join(expanded[-2:])
        if last_two in CITY_ALIASES and len(expanded) - 2 >= 2:
            extracted_city = CITY_ALIASES[last_two]
            expanded = expanded[:-2]
        elif expanded[-1] in CITY_ALIASES and len(expanded) - 1 >= 2:
            extracted_city = CITY_ALIASES[expanded[-1]]
            expanded = expanded[:-1]

    # Strip trailing stop/connector word if leftover after city removal
    while expanded and expanded[-1] in {"in", "at", "from"}:
        expanded.pop()

    core_norm = " ".join(expanded).strip()
    dist_words = frozenset(t for t in expanded if t in DISTINGUISHING_WORDS)
    return NormalizedOrg(
        raw=raw_str,
        clean_raw=clean_raw,
        core_norm=core_norm,
        extracted_city=extracted_city,
        inline_acronym=inline_acronym,
        distinguishing_words=dist_words,
        is_invalid=not bool(core_norm),
        invalid_reason="Empty after normalization" if not core_norm else None,
    )


def _acronym_candidates(core_norm: str) -> Set[str]:
    """Generate short-form acronym keys from a normalized multi-word institution name."""
    words = [w for w in core_norm.split() if w]
    if len(words) < 2:
        return set()
    cands: Set[str] = set()
    all_init = "".join(w[0] for w in words)
    no_stop = [w for w in words if w not in STOPWORDS]
    no_stop_init = "".join(w[0] for w in no_stop)
    for c in (all_init, no_stop_init):
        if len(c) >= 2:
            cands.add(c)
    # Prefix acronym + initials of remaining non-stop words: e.g. "rns institute of technology" -> "rnsit"
    if 2 <= len(words[0]) <= 5 and len(no_stop) >= 2:
        cands.add(words[0] + "".join(w[0] for w in no_stop[1:]))
    # Also include first-letter + trailing '& management' variant: 'bmsitm'
    return cands


def load_aliases_config(aliases_path: Optional[Path] = None) -> Dict[str, Any]:
    path = aliases_path or DEFAULT_ALIASES_PATH
    if not path.exists():
        return {"organizations": [], "ambiguous_acronyms": [], "decisions": {"accepted": {}, "rejected_pairs": [], "never_merge": []}}
    with path.open("r", encoding="utf-8") as f:
        data = yaml.safe_load(f) or {}
    data.setdefault("organizations", [])
    data.setdefault("ambiguous_acronyms", [])
    dec = data.setdefault("decisions", {})
    dec.setdefault("accepted", {})
    dec.setdefault("rejected_pairs", [])
    dec.setdefault("never_merge", [])
    return data


def save_aliases_config(data: Dict[str, Any], aliases_path: Optional[Path] = None) -> None:
    path = aliases_path or DEFAULT_ALIASES_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, sort_keys=False, allow_unicode=True)


def _pair_key(a: str, b: str) -> Tuple[str, str]:
    na, nb = a.strip().lower(), b.strip().lower()
    return (na, nb) if na <= nb else (nb, na)


def _has_incompatible_distinguishing_words(na: NormalizedOrg, nb: NormalizedOrg) -> bool:
    if na.distinguishing_words and nb.distinguishing_words:
        return na.distinguishing_words != nb.distinguishing_words
    return False


def _has_conflicting_city(na: NormalizedOrg, nb: NormalizedOrg) -> bool:
    if na.extracted_city and nb.extracted_city:
        return na.extracted_city != nb.extracted_city
    return False


def _tokens_fuzzy_compatible(core_a: str, core_b: str) -> bool:
    """Ensure every differing non-stopword token is a plausible typo (no differing short acronyms like APS vs ACS)."""
    ta = set(core_a.split()) - STOPWORDS
    tb = set(core_b.split()) - STOPWORDS
    da = sorted(ta - tb)
    db = sorted(tb - ta)
    if not da and not db:
        return True
    if not da or not db:
        return True
    # Every differing short token (<= 4 chars) must match closely (length >= 5 or exact)
    for tok in da:
        best = max(fuzz.ratio(tok, other) for other in db)
        if len(tok) <= 4 and best < 95:
            return False
        if best < 75:
            return False
    for tok in db:
        best = max(fuzz.ratio(tok, other) for other in da)
        if len(tok) <= 4 and best < 95:
            return False
        if best < 75:
            return False
    return True


def resolve_organizations(
    value_counts: Counter[str],
    row_usns_by_value: Optional[Dict[str, Counter[str]]] = None,
    aliases_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Run the 5-stage resolution pipeline over distinct organization values:
    1. Normalize
    2. Exact match against aliases.yaml + persisted user decisions
    3. Acronym matching (non-ambiguous short -> long forms present in data)
    4. Fuzzy matching (rapidfuzz) with distinguishing-word & city guards
    5. USN evidence (learned from confident matches; supports or flags conflict, never overrides alone)
    """
    row_usns_by_value = row_usns_by_value or {}
    cfg = load_aliases_config(aliases_path)
    orgs = cfg.get("organizations", [])
    ambiguous_set = {str(a).strip().lower() for a in cfg.get("ambiguous_acronyms", [])}
    decisions = cfg.get("decisions", {})
    saved_accepted: Dict[str, str] = decisions.get("accepted", {})
    rejected_pairs = {_pair_key(p[0], p[1]) for p in decisions.get("rejected_pairs", []) if len(p) == 2}
    never_merge_pairs = {_pair_key(p[0], p[1]) for p in decisions.get("never_merge", []) if len(p) == 2}

    # Build lookup tables from aliases.yaml
    yaml_norm_to_entry: Dict[str, Dict[str, Any]] = {}
    yaml_canon_to_city: Dict[str, Optional[str]] = {}
    yaml_usn_to_canon: Dict[str, str] = {}
    yaml_canon_to_usns: Dict[str, Set[str]] = defaultdict(set)

    for entry in orgs:
        canon = str(entry.get("canonical", "")).strip()
        if not canon:
            continue
        city = entry.get("city")
        yaml_canon_to_city[canon] = city
        for code in entry.get("usn_codes", []) or []:
            cu = str(code).strip().upper()
            if cu:
                yaml_usn_to_canon[cu] = canon
                yaml_canon_to_usns[canon].add(cu)
        for nm in entry.get("never_merge_with", []) or []:
            never_merge_pairs.add(_pair_key(canon, str(nm)))
        for cand in [canon] + list(entry.get("aliases", []) or []):
            nc = normalize_org_name(cand)
            if not nc.is_invalid and nc.core_norm:
                yaml_norm_to_entry[nc.core_norm] = entry
            clean_key = re.sub(r"[^a-z0-9]+", "", str(cand).lower())
            if clean_key:
                yaml_norm_to_entry.setdefault(clean_key, entry)

    def _is_forbidden_merge(name_a: str, name_b: str) -> bool:
        return (
            _pair_key(name_a, name_b) in never_merge_pairs
            or _pair_key(name_a, name_b) in rejected_pairs
        )

    # Stage 1: Normalize every distinct input value
    norm_map: Dict[str, NormalizedOrg] = {}
    for raw_val in value_counts.keys():
        norm_map[raw_val] = normalize_org_name(raw_val)

    # Pre-index valid multi-word long forms present in data for Stage 3 & Stage 4
    long_form_groups: Dict[str, List[str]] = defaultdict(list)
    for raw_val, norg in norm_map.items():
        if norg.is_invalid:
            continue
        if len(norg.core_norm.split()) >= 2 and len(norg.core_norm) >= 12:
            long_form_groups[norg.core_norm].append(raw_val)

    # Choose clean display canonical for each long-form cluster (preferring YAML canonical if matched)
    long_form_canonical: Dict[str, str] = {}
    long_form_totals: Dict[str, int] = {}
    for core, members in long_form_groups.items():
        long_form_totals[core] = sum(value_counts[m] for m in members)
        if core in yaml_norm_to_entry:
            long_form_canonical[core] = yaml_norm_to_entry[core]["canonical"]
        else:
            best = max(members, key=lambda m: (value_counts[m], -len(m), m))
            long_form_canonical[core] = norm_map[best].clean_raw

    # Pre-merge high-confidence fuzzy typo long forms into YAML canonicals or higher-count canonicals
    # so typo clusters don't fragment Stage 2C / Stage 3 acronym matching
    sorted_long_cores = sorted(long_form_groups.keys(), key=lambda c: (-long_form_totals[c], c))
    yaml_canon_norms = [
        (str(e["canonical"]), normalize_org_name(str(e["canonical"])))
        for e in orgs
        if e.get("canonical")
    ]
    core_redirects: Dict[str, str] = {}
    yaml_redirects: Dict[str, str] = {}

    for idx, core in enumerate(sorted_long_cores):
        if core in yaml_norm_to_entry:
            continue
        cnorm = normalize_org_name(long_form_canonical[core])
        # Check YAML canonicals first (e.g. 'Dayanand Sagar Academy...' -> 'Dayananda Sagar Academy...')
        matched_yaml = False
        for ycanon, ynorm in yaml_canon_norms:
            if not ynorm.core_norm or len(ynorm.core_norm) < 10:
                continue
            if _is_forbidden_merge(cnorm.clean_raw, ycanon):
                continue
            if _has_incompatible_distinguishing_words(cnorm, ynorm):
                continue
            if _has_conflicting_city(cnorm, ynorm):
                continue
            score = float(fuzz.token_sort_ratio(core, ynorm.core_norm))
            if score >= 92.0 and _tokens_fuzzy_compatible(core, ynorm.core_norm):
                yaml_redirects[core] = ycanon
                long_form_canonical[core] = ycanon
                matched_yaml = True
                break
        if matched_yaml:
            continue

        for higher_core in sorted_long_cores[:idx]:
            target_core = core_redirects.get(higher_core, higher_core)
            h_canon = long_form_canonical[target_core]
            hnorm = normalize_org_name(h_canon)
            if _is_forbidden_merge(cnorm.clean_raw, h_canon):
                continue
            if _has_incompatible_distinguishing_words(cnorm, hnorm):
                continue
            if _has_conflicting_city(cnorm, hnorm):
                continue
            score = float(fuzz.token_sort_ratio(core, target_core))
            if score >= 92.0 and _tokens_fuzzy_compatible(core, target_core):
                core_redirects[core] = target_core
                break

    for core, target_core in core_redirects.items():
        long_form_canonical[core] = long_form_canonical[target_core]

    # Map acronyms -> matching distinct long-form canonicals present in the data
    acronym_to_long_cores: Dict[str, Set[str]] = defaultdict(set)
    for core in long_form_groups:
        target_core = core_redirects.get(core, core)
        for acr in _acronym_candidates(core):
            acronym_to_long_cores[acr].add(target_core)
        for m in long_form_groups[core]:
            if norm_map[m].inline_acronym:
                acronym_to_long_cores[norm_map[m].inline_acronym.lower()].add(target_core)

    # Build canonical targets for fuzzy comparison (only primary/redirected canonicals)
    canonical_targets: Dict[str, NormalizedOrg] = {}
    for core, canon in long_form_canonical.items():
        if core not in core_redirects and core not in yaml_redirects:
            canonical_targets[canon] = normalize_org_name(canon)
    for entry in orgs:
        c = entry.get("canonical")
        if c and c not in canonical_targets:
            canonical_targets[c] = normalize_org_name(c)

    # Stages 2, 3, 4 resolution per distinct value
    results: Dict[str, Dict[str, Any]] = {}

    for raw_val, count in value_counts.items():
        norg = norm_map[raw_val]

        if norg.is_invalid:
            results[raw_val] = {
                "original": raw_val,
                "display_original": norg.clean_raw,
                "normalized": norg.core_norm,
                "city": norg.extracted_city,
                "canonical": norg.clean_raw if "@" not in raw_val else mask_email(raw_val),
                "suggested_canonical": None,
                "confidence": 0.0,
                "tier": "low",
                "reason": norg.invalid_reason or "Blank or invalid organization value",
                "stage": "normalize",
                "row_count": int(count),
                "reviewed": True,
                "usn_evidence": None,
            }
            continue

        # Stage 2A: Saved user decision from previous review
        if raw_val in saved_accepted or norg.core_norm in saved_accepted:
            target = saved_accepted.get(raw_val) or saved_accepted[norg.core_norm]
            results[raw_val] = {
                "original": raw_val,
                "display_original": norg.clean_raw,
                "normalized": norg.core_norm,
                "city": norg.extracted_city,
                "canonical": target,
                "suggested_canonical": target,
                "confidence": 1.0,
                "tier": "high",
                "reason": "Saved user decision",
                "stage": "user_decision",
                "row_count": int(count),
                "reviewed": True,
                "usn_evidence": None,
            }
            continue

        # Stage 2B: Exact match against aliases.yaml (core_norm or alphanumeric key)
        alnum_key = re.sub(r"[^a-z0-9]+", "", norg.core_norm)
        yaml_entry = yaml_norm_to_entry.get(norg.core_norm) or yaml_norm_to_entry.get(alnum_key)
        if yaml_entry is not None:
            canon = yaml_entry["canonical"]
            entry_city = yaml_entry.get("city")
            if norg.extracted_city and entry_city and norg.extracted_city != entry_city:
                # City mismatch with aliases.yaml -> flag for review instead of auto-merge
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": norg.clean_raw,
                    "suggested_canonical": canon,
                    "confidence": 0.72,
                    "tier": "medium",
                    "reason": f"City mismatch vs aliases.yaml ({norg.extracted_city} != {entry_city})",
                    "stage": "aliases_yaml",
                    "row_count": int(count),
                    "reviewed": False,
                    "usn_evidence": None,
                }
            else:
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city or entry_city,
                    "canonical": canon,
                    "suggested_canonical": canon,
                    "confidence": 0.99,
                    "tier": "high",
                    "reason": "Exact match in aliases.yaml",
                    "stage": "aliases_yaml",
                    "row_count": int(count),
                    "reviewed": True,
                    "usn_evidence": None,
                }
            continue

        # Stage 2C: Exact normalized long-form match (or redirected typo cluster)
        if norg.core_norm in long_form_canonical and not _is_forbidden_merge(norg.clean_raw, long_form_canonical[norg.core_norm]):
            canon = long_form_canonical[norg.core_norm]
            canon_norm = normalize_org_name(canon)
            if _has_conflicting_city(norg, canon_norm):
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": norg.clean_raw,
                    "suggested_canonical": canon,
                    "confidence": 0.78,
                    "tier": "medium",
                    "reason": f"Same name, different city ({norg.extracted_city} vs {canon_norm.extracted_city})",
                    "stage": "normalize",
                    "row_count": int(count),
                    "reviewed": False,
                    "usn_evidence": None,
                }
                continue
            is_redirected = norg.core_norm in core_redirects or norg.core_norm in yaml_redirects
            has_multiple_variants = len(long_form_groups[norg.core_norm]) >= 2
            if is_redirected or has_multiple_variants:
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": canon,
                    "suggested_canonical": canon,
                    "confidence": 0.94 if is_redirected else 0.97,
                    "tier": "high",
                    "reason": "Fuzzy typo match" if is_redirected else "Normalized exact match",
                    "stage": "fuzzy" if is_redirected else "normalize",
                    "row_count": int(count),
                    "reviewed": True,
                    "usn_evidence": None,
                }
            else:
                # Single-variant distinct long form in data: keep distinct ('low' unmerged, confident own identity)
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": canon,
                    "suggested_canonical": None,
                    "confidence": 0.90,
                    "tier": "low",
                    "reason": "Distinct organization",
                    "stage": "distinct",
                    "row_count": int(count),
                    "reviewed": True,
                    "usn_evidence": None,
                }
            continue

        # Stage 3: Acronym matching against long forms present in the data
        is_short_form = len(norg.core_norm.split()) <= 2 and 2 <= len(alnum_key) <= 9
        if is_short_form:
            matching_cores = [
                c
                for c in acronym_to_long_cores.get(alnum_key, set())
                if not _is_forbidden_merge(norg.clean_raw, long_form_canonical[c])
                and not _has_conflicting_city(norg, normalize_org_name(long_form_canonical[c]))
            ]
            # Deduplicate by canonical name
            matching_canons = sorted({long_form_canonical[c] for c in matching_cores})
            if len(matching_canons) >= 2 or (alnum_key in ambiguous_set and len(matching_canons) != 1) or (
                alnum_key in ambiguous_set and not norg.extracted_city
            ):
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": norg.clean_raw,
                    "suggested_canonical": matching_canons[0] if len(matching_canons) == 1 else None,
                    "candidates": matching_canons,
                    "confidence": 0.55,
                    "tier": "medium" if matching_canons else "low",
                    "reason": (
                        f"Ambiguous acronym ({', '.join(matching_canons)})"
                        if matching_canons
                        else "Ambiguous short form — not auto-merged"
                    ),
                    "stage": "acronym",
                    "row_count": int(count),
                    "reviewed": not bool(matching_canons),
                    "usn_evidence": None,
                }
                continue
            if len(matching_canons) == 1 and len(alnum_key) >= 3:
                canon = matching_canons[0]
                results[raw_val] = {
                    "original": raw_val,
                    "display_original": norg.clean_raw,
                    "normalized": norg.core_norm,
                    "city": norg.extracted_city,
                    "canonical": canon,
                    "suggested_canonical": canon,
                    "confidence": 0.92,
                    "tier": "high",
                    "reason": f"Unambiguous acronym match -> {canon}",
                    "stage": "acronym",
                    "row_count": int(count),
                    "reviewed": True,
                    "usn_evidence": None,
                }
                continue

        # Stage 4: Fuzzy matching (rapidfuzz) for typos on multi-word/long names (>= 10 chars)
        best_canon: Optional[str] = None
        best_score = 0.0
        if len(norg.core_norm) >= 10 and not is_short_form:
            for canon, tnorm in canonical_targets.items():
                if not tnorm.core_norm or len(tnorm.core_norm) < 10:
                    continue
                if _is_forbidden_merge(norg.clean_raw, canon) or _is_forbidden_merge(norg.core_norm, canon):
                    continue
                if _has_incompatible_distinguishing_words(norg, tnorm):
                    continue
                if _has_conflicting_city(norg, tnorm):
                    continue

                score = float(fuzz.token_sort_ratio(norg.core_norm, tnorm.core_norm))
                if not _tokens_fuzzy_compatible(norg.core_norm, tnorm.core_norm) and score >= 90:
                    score = min(score, 86.0)

                if score > best_score:
                    best_score = score
                    best_canon = canon

        if best_canon is not None and best_score >= 92.0:
            results[raw_val] = {
                "original": raw_val,
                "display_original": norg.clean_raw,
                "normalized": norg.core_norm,
                "city": norg.extracted_city,
                "canonical": best_canon,
                "suggested_canonical": best_canon,
                "confidence": round(best_score / 100.0, 2),
                "tier": "high",
                "reason": f"Fuzzy typo match ({best_score:.0f}%)",
                "stage": "fuzzy",
                "row_count": int(count),
                "reviewed": True,
                "usn_evidence": None,
            }
        elif best_canon is not None and best_score >= 80.0:
            results[raw_val] = {
                "original": raw_val,
                "display_original": norg.clean_raw,
                "normalized": norg.core_norm,
                "city": norg.extracted_city,
                "canonical": norg.clean_raw,
                "suggested_canonical": best_canon,
                "confidence": round(best_score / 100.0, 2),
                "tier": "medium",
                "reason": f"Fuzzy candidate ({best_score:.0f}%) — review",
                "stage": "fuzzy",
                "row_count": int(count),
                "reviewed": False,
                "usn_evidence": None,
            }
        else:
            results[raw_val] = {
                "original": raw_val,
                "display_original": norg.clean_raw,
                "normalized": norg.core_norm,
                "city": norg.extracted_city,
                "canonical": norg.clean_raw,
                "suggested_canonical": None,
                "confidence": round(best_score / 100.0, 2) if best_score > 0 else 0.4,
                "tier": "low",
                "reason": "Distinct organization (no confident match)",
                "stage": "unmatched",
                "row_count": int(count),
                "reviewed": True,
                "usn_evidence": None,
            }

    # Stage 5: USN Evidence — learn USN code -> canonical from confident matches & support/flag others
    learned_usn_counts: Dict[str, Counter[str]] = defaultdict(Counter)
    for raw_val, res in results.items():
        if (res["tier"] == "high" or res["stage"] == "distinct") and not norm_map[raw_val].is_invalid:
            usn_ctr = row_usns_by_value.get(raw_val)
            if usn_ctr:
                for code, cnt in usn_ctr.items():
                    learned_usn_counts[code][res["canonical"]] += cnt

    learned_usn_map: Dict[str, str] = dict(yaml_usn_to_canon)
    canon_to_learned_usns: Dict[str, Set[str]] = defaultdict(set, {k: set(v) for k, v in yaml_canon_to_usns.items()})
    for code, ctr in learned_usn_counts.items():
        total_code = sum(ctr.values())
        top_canon, top_cnt = ctr.most_common(1)[0]
        if total_code >= 2 and (top_cnt / total_code) >= 0.70:
            learned_usn_map.setdefault(code, top_canon)
            canon_to_learned_usns[top_canon].add(code)

    for raw_val, res in results.items():
        if norm_map[raw_val].is_invalid:
            continue
        usn_ctr = row_usns_by_value.get(raw_val)
        if not usn_ctr:
            continue
        total_u = sum(usn_ctr.values())
        dom_code, dom_cnt = usn_ctr.most_common(1)[0]
        dom_ratio = dom_cnt / max(1, total_u)
        usn_owner = learned_usn_map.get(dom_code)
        res["usn_evidence"] = {
            "dominant_code": dom_code,
            "code_count": dom_cnt,
            "total_with_usn": total_u,
            "learned_canonical": usn_owner,
        }

        target_canon = res["suggested_canonical"] or res["canonical"]
        if res["stage"] == "user_decision":
            continue

        # Support medium candidate if USN matches suggested canonical
        if res["tier"] == "medium" and res["suggested_canonical"] and usn_owner == res["suggested_canonical"] and dom_ratio >= 0.6:
            res["confidence"] = round(min(0.95, res["confidence"] + 0.05), 2)
            res["reason"] = f"{res['reason']} + USN {dom_code} supports"
            if res["confidence"] >= 0.90 and res["stage"] == "fuzzy":
                res["tier"] = "high"
                res["canonical"] = res["suggested_canonical"]
                res["reviewed"] = True

        # Flag conflict if high-confidence match conflicts with a different confident USN owner
        elif (
            res["tier"] == "high"
            and usn_owner is not None
            and usn_owner != target_canon
            and dom_cnt >= 2
            and dom_ratio >= 0.60
            and dom_code not in canon_to_learned_usns.get(target_canon, set())
        ):
            res["tier"] = "medium"
            res["canonical"] = res["display_original"]
            res["suggested_canonical"] = usn_owner if target_canon == res["display_original"] else target_canon
            res["reviewed"] = False
            res["confidence"] = round(min(res["confidence"], 0.75), 2)
            res["reason"] = f"{res['reason']} | USN conflict: rows carry {dom_code} ({usn_owner})"

    resolved_list = sorted(
        results.values(),
        key=lambda r: (
            0 if r["tier"] == "medium" and not r["reviewed"] else 1,
            -r["row_count"],
            r["display_original"],
        ),
    )
    unreviewed_count = sum(1 for r in resolved_list if not r["reviewed"])
    auto_merged_count = sum(
        1 for r in resolved_list if r["tier"] == "high" and r["canonical"] != r["display_original"]
    )
    canonical_counts: Counter[str] = Counter()
    for r in resolved_list:
        if not norm_map[r["original"]].is_invalid:
            canonical_counts[r["canonical"]] += r["row_count"]

    return {
        "items": resolved_list,
        "summary": {
            "distinct_raw": len(resolved_list),
            "distinct_canonical": len(canonical_counts),
            "auto_merged_variants": auto_merged_count,
            "unreviewed_count": unreviewed_count,
            "learned_usn_codes": {k: v for k, v in sorted(learned_usn_map.items())},
        },
        "canonical_counts": [
            {"canonical": k, "count": int(v)} for k, v in canonical_counts.most_common()
        ],
    }


def extract_college_and_usn_data(
    dataframes: Dict[str, pd.DataFrame],
    schema: Dict[str, Any],
    active_tables: List[str],
) -> Tuple[Counter[str], Dict[str, Counter[str]]]:
    """Collect distinct college strings and per-value 3-char USN prefix counts across active tables."""
    counts: Counter[str] = Counter()
    usns_by_val: Dict[str, Counter[str]] = defaultdict(Counter)

    for tname in active_tables:
        df = dataframes[tname]
        t_schema = schema["tables"].get(tname, [])
        college_cols = [c["column"] for c in t_schema if c.get("semantic_role") == "college"]
        usn_cols = [c["column"] for c in t_schema if c.get("semantic_role") == "student_id"]
        usn_col = usn_cols[0] if usn_cols else None

        for ccol in college_cols:
            for idx, raw in df[ccol].items():
                if raw is None or (isinstance(raw, float) and pd.isna(raw)):
                    continue
                s = str(raw).strip()
                if not s:
                    continue
                counts[s] += 1
                if usn_col is not None:
                    uval = df.at[idx, usn_col]
                    if uval is not None and not (isinstance(uval, float) and pd.isna(uval)):
                        usn_clean = re.sub(r"\s+", "", str(uval).strip().upper())
                        m = USN_PREFIX_RE.match(usn_clean)
                        if m:
                            usns_by_val[s][m.group(1)] += 1
    return counts, usns_by_val


def apply_review_decision(
    action: Literal["accept", "reject", "rename", "split", "undo", "reset"],
    original: Optional[str] = None,
    canonical: Optional[str] = None,
    aliases_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """Persist a user review decision (accept/reject/rename/split/undo) to aliases.yaml."""
    cfg = load_aliases_config(aliases_path)
    dec = cfg.setdefault("decisions", {"accepted": {}, "rejected_pairs": [], "never_merge": []})
    accepted: Dict[str, str] = dec.setdefault("accepted", {})
    rejected_pairs: List[List[str]] = dec.setdefault("rejected_pairs", [])
    never_merge: List[List[str]] = dec.setdefault("never_merge", [])

    if action == "reset":
        dec["accepted"] = {}
        dec["rejected_pairs"] = []
        dec["never_merge"] = []
        save_aliases_config(cfg, aliases_path)
        return cfg

    if not original:
        raise ValueError("Original organization value is required.")

    norg = normalize_org_name(original)

    if action == "accept":
        target = (canonical or "").strip()
        if not target:
            raise ValueError("Canonical target is required to accept a merge.")
        accepted[original] = target
        if norg.core_norm:
            accepted[norg.core_norm] = target
        # Also ensure it's removed from rejected pairs if previously rejected
        pk = _pair_key(original, target)
        rejected_pairs[:] = [p for p in rejected_pairs if _pair_key(p[0], p[1]) != pk]

    elif action == "rename":
        target = (canonical or "").strip()
        if not target:
            raise ValueError("New canonical name is required for rename.")
        accepted[original] = target
        if norg.core_norm:
            accepted[norg.core_norm] = target

    elif action == "reject":
        # Keep original unmerged and record rejected pair if canonical provided
        accepted[original] = norg.clean_raw or original
        if canonical and canonical.strip():
            pk = list(_pair_key(original, canonical))
            if pk not in rejected_pairs:
                rejected_pairs.append(pk)

    elif action == "split":
        accepted[original] = norg.clean_raw or original
        if canonical and canonical.strip() and canonical.strip() != original:
            pk = list(_pair_key(original, canonical))
            if pk not in never_merge:
                never_merge.append(pk)

    elif action == "undo":
        # Revert user decision back to automatic pipeline behavior
        accepted.pop(original, None)
        if norg.core_norm:
            accepted.pop(norg.core_norm, None)
        orig_low = original.strip().lower()
        core_low = norg.core_norm.lower()
        rejected_pairs[:] = [
            p for p in rejected_pairs if p[0].lower() not in (orig_low, core_low) and p[1].lower() not in (orig_low, core_low)
        ]
        never_merge[:] = [
            p for p in never_merge if p[0].lower() not in (orig_low, core_low) and p[1].lower() not in (orig_low, core_low)
        ]

    save_aliases_config(cfg, aliases_path)
    return cfg

"""Generic college/institution alias suggestion and mapping helpers (zero hardcoded names)."""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from typing import Any, Dict, List, Set, Tuple

import pandas as pd

STOPWORDS = {"of", "and", "the", "for", "in", "at", "on", "to"}


def _clean_space(s: str) -> str:
    return re.sub(r"\s+", " ", s.strip())


def _norm_alnum(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def _acronym_candidates(name: str) -> Set[str]:
    """Generate plausible acronym/initialism strings from a multi-word institution name."""
    words = [w for w in re.split(r"[^A-Za-z0-9]+", name.strip()) if w]
    if len(words) < 2:
        return set()

    candidates: Set[str] = set()
    # 1. Standard initials (with and without stopwords)
    all_init = "".join(w[0].lower() for w in words)
    no_stop_words = [w for w in words if w.lower() not in STOPWORDS]
    no_stop_init = "".join(w[0].lower() for w in no_stop_words)
    for c in (all_init, no_stop_init):
        if len(c) >= 2:
            candidates.add(c)

    # 2. Leading short word/acronym + remaining initials (e.g. "RNS Institute of Technology" -> "rnsit")
    if 2 <= len(words[0]) <= 5 and len(no_stop_words) >= 2:
        prefix = words[0].lower()
        rest_no_stop = "".join(w[0].lower() for w in no_stop_words[1:])
        candidates.add(prefix + rest_no_stop)
        if len(no_stop_words) >= 3:
            # Also without trailing location token
            candidates.add(prefix + "".join(w[0].lower() for w in no_stop_words[1:-1]))

    # 3. Single-letter initials collapsed at start (e.g. "R N S Institute of Technology" -> "rnsit")
    # If first k words are single letters, combine them + initials of remaining non-stop words
    lead_singles = []
    idx = 0
    while idx < len(words) and len(words[idx]) == 1:
        lead_singles.append(words[idx].lower())
        idx += 1
    if len(lead_singles) >= 2 and idx < len(words):
        rem_no_stop = [w for w in words[idx:] if w.lower() not in STOPWORDS]
        if rem_no_stop:
            candidates.add("".join(lead_singles) + "".join(w[0].lower() for w in rem_no_stop))
            if len(rem_no_stop) >= 2:
                candidates.add("".join(lead_singles) + "".join(w[0].lower() for w in rem_no_stop[:-1]))

    return candidates


def collect_college_counts(
    dataframes: Dict[str, pd.DataFrame],
    schema: Dict[str, Any],
    active_tables: List[str],
) -> Counter[str]:
    counts: Counter[str] = Counter()
    for tname in active_tables:
        df = dataframes[tname]
        for col_meta in schema["tables"].get(tname, []):
            if col_meta.get("semantic_role") == "college":
                for raw in df[col_meta["column"]].dropna().tolist():
                    cleaned = _clean_space(str(raw))
                    if cleaned:
                        counts[cleaned] += 1
    return counts


def suggest_college_aliases(
    counts: Counter[str],
    confirmed_aliases: Dict[str, str],
) -> List[Dict[str, Any]]:
    """Suggest variant clusters to merge based on normalization, acronyms, and string similarity."""
    if not counts:
        return []

    # Union-find over raw values that are not yet mapped as an alias variant
    values = [v for v in counts.keys() if v not in confirmed_aliases]
    if len(values) < 2:
        return []

    parent = {v: v for v in values}
    reasons: Dict[Tuple[str, str], str] = {}

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: str, b: str, reason: str) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra
            reasons[(a, b)] = reason

    # 1. Exact alphanumeric/case/punctuation matches
    by_norm: Dict[str, List[str]] = defaultdict(list)
    for v in values:
        by_norm[_norm_alnum(v)].append(v)
    for grp in by_norm.values():
        if len(grp) > 1:
            base = grp[0]
            for other in grp[1:]:
                union(base, other, "Case/punctuation match")

    # 2. Acronym matches (short single-token norms vs multi-word acronym candidates)
    norm_to_rep: Dict[str, str] = {}
    for v in values:
        n = _norm_alnum(v)
        if n not in norm_to_rep or counts[v] > counts[norm_to_rep[n]]:
            norm_to_rep[n] = v

    short_norms = {
        _norm_alnum(v): v
        for v in values
        if 2 <= len(_norm_alnum(v)) <= 10 and " " not in v.strip()
    }
    for v in values:
        acronyms = _acronym_candidates(v)
        for acr in acronyms:
            if acr in short_norms and _norm_alnum(v) != acr:
                union(short_norms[acr], v, "Acronym match")

    # 3. High string similarity among top 60 most frequent distinct normalized forms
    top_vals = sorted(
        list({find(v) for v in values}),
        key=lambda x: -counts[x],
    )[:60]
    for i, va in enumerate(top_vals):
        na = _norm_alnum(va)
        if len(na) < 6:
            continue
        for vb in top_vals[i + 1 :]:
            nb = _norm_alnum(vb)
            if len(nb) < 6:
                continue
            if abs(len(na) - len(nb)) > max(4, int(max(len(na), len(nb)) * 0.3)):
                continue
            ratio = SequenceMatcher(None, na, nb).ratio()
            if ratio >= 0.88:
                union(va, vb, "Similar spelling")

    # Gather clusters with >= 2 variants
    clusters: Dict[str, List[str]] = defaultdict(list)
    for v in values:
        clusters[find(v)].append(v)

    suggestions: List[Dict[str, Any]] = []
    for root, members in clusters.items():
        if len(members) < 2:
            continue
        members_sorted = sorted(members, key=lambda m: (-counts[m], -len(m), m))
        # Prefer highest-count clean label as default canonical suggestion
        canonical = members_sorted[0]
        total = sum(counts[m] for m in members_sorted)
        cluster_reasons = sorted(
            {
                r
                for (a, b), r in reasons.items()
                if find(a) == root or find(b) == root
            }
        )
        suggestions.append(
            {
                "id": f"alias::{_norm_alnum(canonical)}",
                "canonical": canonical,
                "variants": [{"value": m, "count": int(counts[m])} for m in members_sorted],
                "total_count": int(total),
                "reason": ", ".join(cluster_reasons) or "Variant match",
            }
        )

    suggestions.sort(key=lambda s: -s["total_count"])
    return suggestions[:25]

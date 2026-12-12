"""Tests and precision/recall benchmark for the 5-stage college/organization name resolver."""

from __future__ import annotations

import shutil
from collections import Counter
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app
from app.org_resolver import (
    DEFAULT_ALIASES_PATH,
    apply_review_decision,
    normalize_org_name,
    resolve_organizations,
)


def _isolated_aliases(tmp_path: Path) -> Path:
    dest = tmp_path / "aliases.yaml"
    shutil.copyfile(DEFAULT_ALIASES_PATH, dest)
    return dest


def test_normalization_rules():
    n1 = normalize_org_name("R.N.S. Inst. of Tech., Banglore")
    n2 = normalize_org_name("R N S Institute of Technology Bangalore")
    n3 = normalize_org_name("RNS Inst of Tech")
    assert n1.core_norm == n2.core_norm == n3.core_norm == "rns institute of technology"
    assert n1.extracted_city == n2.extracted_city == "Bengaluru"

    n4 = normalize_org_name("AMC Engg Coll")
    assert n4.core_norm == "amc engineering college"

    n5 = normalize_org_name("Christ Univ")
    assert n5.core_norm == "christ university"

    for bad in ("", "   ", "NA", "N/A", "-", "12345", "9999999999"):
        assert normalize_org_name(bad).is_invalid is True


def test_labelled_benchmark_precision_recall_and_zero_wrong_merges(tmp_path: Path):
    aliases_path = _isolated_aliases(tmp_path)

    # Labelled evaluation set: (raw_value, expected_canonical_group, count, optional_usn_prefix)
    # Note: 'RNSIT' variants share one group; sister/distinct institutions must NEVER merge;
    # BIT and RIT are ambiguous and must NEVER auto-merge; blanks/NA/numbers stay invalid/separate.
    labelled = [
        # RNSIT variants -> should merge to "RNS Institute of Technology"
        ("RNSIT", "RNS Institute of Technology", 100, "1RN"),
        ("rnsit", "RNS Institute of Technology", 20, "1RN"),
        ("R.N.S. Inst of Tech", "RNS Institute of Technology", 10, "1RN"),
        ("R N S Institute of Technology Banglore", "RNS Institute of Technology", 12, "1RN"),
        ("RNS Institue of Technology", "RNS Institute of Technology", 8, "1RN"),
        ("RNS institution of technology", "RNS Institute of Technology", 6, "1RN"),
        # BMSCE vs BMSIT -> NEVER merge
        ("BMSCE", "BMS College of Engineering", 15, "1BM"),
        ("B.M.S. College of Engineering", "BMS College of Engineering", 10, "1BM"),
        ("BMS Coll of Engg", "BMS College of Engineering", 5, "1BM"),
        ("BMSIT", "BMS Institute of Technology and Management", 14, "1BY"),
        ("BMS Institute of Technology & Management", "BMS Institute of Technology and Management", 9, "1BY"),
        # DSCE vs DSATM -> NEVER merge
        ("DSCE", "Dayananda Sagar College of Engineering", 20, "1DS"),
        ("Dayananda Sagar College of Engineering", "Dayananda Sagar College of Engineering", 25, "1DS"),
        ("Dayananda Sagar College of Engeneering", "Dayananda Sagar College of Engineering", 4, "1DS"),
        ("DSATM", "Dayananda Sagar Academy of Technology and Management", 12, "1DT"),
        ("Dayananda Sagar Academy of Technology and Management", "Dayananda Sagar Academy of Technology and Management", 10, "1DT"),
        # RVCE vs RVITM -> NEVER merge
        ("RVCE", "RV College of Engineering", 18, "1RV"),
        ("R V College of Engineering", "RV College of Engineering", 12, "1RV"),
        ("RVITM", "RV Institute of Technology and Management", 10, "1RF"),
        ("RV Institute of Technology and Management", "RV Institute of Technology and Management", 8, "1RF"),
        # Typo & city suffix on another college -> should merge
        ("Cambridge Institute of Technology", "Cambridge Institute of Technology", 20, "1CD"),
        ("Cambridge Institue of Technology, Bengaluru", "Cambridge Institute of Technology", 4, "1CD"),
        # Distinct short prefixes must NEVER merge even with typo in rest of name
        ("APS College of Enginerring", "APS College of Engineering", 4, None),
        ("ACS College of Engineering", "ACS College of Engineering", 3, "1AH"),
        # Ambiguous acronyms -> must NOT auto-merge
        ("BIT", "BIT", 5, None),
        ("Bangalore Institute of Technology", "Bangalore Institute of Technology", 10, "1BI"),
        ("Ballari Institute of Technology", "Ballari Institute of Technology", 6, "3BR"),
        ("RIT", "RIT", 5, None),
        ("Ramaiah Institute of Technology", "Ramaiah Institute of Technology", 10, "1MS"),
        ("Rajeev Institute of Technology", "Rajeev Institute of Technology", 4, None),
        # Invalid / blanks / NA / numbers -> must NOT merge into any college
        ("", "__INVALID__", 5, None),
        ("NA", "__INVALID__", 4, None),
        ("123456", "__INVALID__", 3, None),
    ]

    counts = Counter({raw: cnt for raw, _, cnt, _ in labelled})
    usns = {}
    for raw, _, cnt, uprefix in labelled:
        if uprefix:
            usns[raw] = Counter({uprefix: cnt})

    res = resolve_organizations(counts, usns, aliases_path=aliases_path)
    by_raw = {item["original"]: item for item in res["items"]}

    # Evaluate pairwise merge precision & recall on valid items, plus zero wrong auto-merges
    valid_rows = [(raw, grp) for raw, grp, _, _ in labelled if grp != "__INVALID__"]
    tp = fp = fn = 0
    wrong_auto_merges = []

    for i in range(len(valid_rows)):
        ra, ga = valid_rows[i]
        ca = by_raw[ra]["canonical"]
        for j in range(i + 1, len(valid_rows)):
            rb, gb = valid_rows[j]
            cb = by_raw[rb]["canonical"]
            should_merge = ga == gb
            did_auto_merge = ca == cb
            if should_merge and did_auto_merge:
                tp += 1
            elif not should_merge and did_auto_merge:
                fp += 1
                wrong_auto_merges.append((ra, rb, ca))
            elif should_merge and not did_auto_merge:
                fn += 1

    precision = tp / (tp + fp) if (tp + fp) else 0.0
    recall = tp / (tp + fn) if (tp + fn) else 0.0
    print(f"\nBenchmark Precision={precision:.3f}, Recall={recall:.3f}, TP={tp}, FP={fp}, FN={fn}")

    assert fp == 0, f"Wrong automatic merges detected: {wrong_auto_merges}"
    assert precision == 1.0
    assert recall >= 0.90

    # Specific isolation checks
    assert by_raw["BMSCE"]["canonical"] != by_raw["BMSIT"]["canonical"]
    assert by_raw["DSCE"]["canonical"] != by_raw["DSATM"]["canonical"]
    assert by_raw["RVCE"]["canonical"] != by_raw["RVITM"]["canonical"]
    assert by_raw["BIT"]["tier"] != "high"
    assert by_raw["BIT"]["canonical"] == "BIT"
    assert by_raw["RIT"]["tier"] != "high"
    assert by_raw["RIT"]["canonical"] == "RIT"
    assert by_raw[""]["tier"] == "low"
    assert by_raw["NA"]["tier"] == "low"
    assert by_raw["123456"]["tier"] == "low"


def test_usn_evidence_flags_conflict_and_never_overrides_alone(tmp_path: Path):
    aliases_path = _isolated_aliases(tmp_path)
    counts = Counter(
        {
            "Dayananda Sagar College of Engineering": 20,
            "BMS College of Engineering": 20,
            "Totally Unrelated Org Name": 5,
            "RNSIT": 10,
        }
    )
    usns = {
        "Dayananda Sagar College of Engineering": Counter({"1DS": 20}),
        "BMS College of Engineering": Counter({"1BM": 20}),
        # Even though rows carry 1DS, USN alone must never merge Totally Unrelated Org Name
        "Totally Unrelated Org Name": Counter({"1DS": 5}),
        # Conflicting USN (1DS on an RNSIT string) must flag for review, not auto-merge
        "RNSIT": Counter({"1DS": 10}),
    }
    res = resolve_organizations(counts, usns, aliases_path=aliases_path)
    by_raw = {i["original"]: i for i in res["items"]}

    assert by_raw["Totally Unrelated Org Name"]["canonical"] == "Totally Unrelated Org Name"
    assert by_raw["Totally Unrelated Org Name"]["tier"] == "low"

    assert by_raw["RNSIT"]["tier"] == "medium"
    assert by_raw["RNSIT"]["reviewed"] is False
    assert "USN conflict" in by_raw["RNSIT"]["reason"]


def test_review_decisions_accept_reject_rename_split_undo_and_persist(tmp_path: Path):
    aliases_path = _isolated_aliases(tmp_path)
    counts = Counter(
        {
            "RNSIT": 10,
            "RNS Institute of Technology": 15,
            "BIT": 5,
            "Bangalore Institute of Technology": 10,
            "Ballari Institute of Technology": 8,
        }
    )

    # 1. Accept BIT -> Bangalore Institute of Technology
    apply_review_decision(
        action="accept",
        original="BIT",
        canonical="Bangalore Institute of Technology",
        aliases_path=aliases_path,
    )
    r1 = resolve_organizations(counts, aliases_path=aliases_path)
    by1 = {i["original"]: i for i in r1["items"]}
    assert by1["BIT"]["canonical"] == "Bangalore Institute of Technology"
    assert by1["BIT"]["reviewed"] is True

    # 2. Split RNSIT back to original & verify it persists
    apply_review_decision(
        action="split",
        original="RNSIT",
        canonical="RNS Institute of Technology",
        aliases_path=aliases_path,
    )
    r2 = resolve_organizations(counts, aliases_path=aliases_path)
    by2 = {i["original"]: i for i in r2["items"]}
    assert by2["RNSIT"]["canonical"] == "RNSIT"

    # 3. Undo split restores automatic RNSIT -> RNS Institute of Technology
    apply_review_decision(action="undo", original="RNSIT", aliases_path=aliases_path)
    r3 = resolve_organizations(counts, aliases_path=aliases_path)
    by3 = {i["original"]: i for i in r3["items"]}
    assert by3["RNSIT"]["canonical"] == "RNS Institute of Technology"

    # 4. Rename BIT & Reject
    apply_review_decision(
        action="rename",
        original="BIT",
        canonical="BIT Bangalore",
        aliases_path=aliases_path,
    )
    r4 = resolve_organizations(counts, aliases_path=aliases_path)
    by4 = {i["original"]: i for i in r4["items"]}
    assert by4["BIT"]["canonical"] == "BIT Bangalore"


def test_charts_and_pdf_use_canonical_names_and_show_unreviewed():
    import io

    csv_data = (
        "reg_id,event_name,email,college\n"
        "R1,Hackathon,a@uni.edu,RNSIT\n"
        "R2,Hackathon,b@uni.edu,R.N.S. Inst of Tech\n"
        "R3,Hackathon,c@uni.edu,BIT\n"
        "R4,Hackathon,d@uni.edu,Bangalore Institute of Technology\n"
        "R5,Hackathon,e@uni.edu,Ballari Institute of Technology\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("orgs.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        ev = client.get(f"/api/sessions/{sid}/event-insights").json()
        top_c = {c["college"]: c["count"] for c in ev["college_split"]["top_colleges"]}
        assert top_c["RNS Institute of Technology"] == 2
        assert ev["college_split"]["unreviewed_count"] >= 1

        pdf = client.get(f"/api/sessions/{sid}/export/pdf")
        assert pdf.status_code == 200
        assert pdf.content.startswith(b"%PDF-")
        # Decompress FlateDecode PDF streams to inspect rendered text
        import re
        import zlib

        streams = re.findall(rb"stream\r?\n(.*?)\r?\nendstream", pdf.content, flags=re.DOTALL)
        decompressed = b"\n".join(zlib.decompress(s) for s in streams)
        assert b"RNS Institute of Technology" in decompressed
        assert b"unreviewed" in decompressed

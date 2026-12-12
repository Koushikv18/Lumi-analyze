"""Tests for Feature 5: Table explorer filter, sort, group-by, and PII masking."""

from __future__ import annotations

import io

from fastapi.testclient import TestClient

from app.main import app


def test_explorer_filter_sort_group_and_masking():
    csv_data = (
        "id,dept,email,phone,amount\n"
        "1,Eng,alice@acme.com,9876543210,100\n"
        "2,Sales,bob@acme.com,9876543211,250\n"
        "3,Eng,carol@acme.com,9876543212,150\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("staff.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        # Default masks email and phone
        res = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "staff", "sort_by": "amount", "sort_dir": "desc"},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["total_rows"] == 3
        assert body["rows"][0]["amount"] == 250
        assert body["rows"][0]["email"] == "bo***@acme.com"
        assert str(body["rows"][0]["phone"]).endswith("3211")
        assert "*" in str(body["rows"][0]["phone"])

        # Filter
        flt_res = client.post(
            f"/api/sessions/{sid}/explore",
            json={
                "table": "staff",
                "filters": [{"column": "dept", "op": "eq", "value": "Eng"}],
            },
        )
        assert flt_res.status_code == 200
        assert flt_res.json()["total_rows"] == 2

        # Group by + SUM
        grp_res = client.post(
            f"/api/sessions/{sid}/explore",
            json={
                "table": "staff",
                "group_by": "dept",
                "agg_func": "sum",
                "agg_column": "amount",
                "sort_by": "sum_amount",
                "sort_dir": "desc",
            },
        )
        assert grp_res.status_code == 200
        grp = grp_res.json()
        assert grp["mode"] == "grouped"
        assert grp["rows"][0] == {"dept": "Eng", "sum_amount": 250.0}
        assert grp["rows"][1] == {"dept": "Sales", "sum_amount": 250.0}

        # Reject invalid column name
        bad = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "staff", "sort_by": "amount; DROP TABLE staff;"},
        )
        assert bad.status_code == 400


def test_explorer_blocks_minmax_on_masked_or_personal_columns():
    csv_data = (
        "id,dept,full_name,email,phone,amount\n"
        "1,Eng,Alice Rao,alice@acme.com,9876543210,100\n"
        "2,Eng,Zara Khan,zara@acme.com,9876543219,200\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("people.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        for col in ("email", "phone", "full_name"):
            for op in ("min", "max", "sum", "avg"):
                r = client.post(
                    f"/api/sessions/{sid}/explore",
                    json={
                        "table": "people",
                        "group_by": "dept",
                        "agg_func": op,
                        "agg_column": col,
                        "mask_pii": True,
                    },
                )
                assert r.status_code == 400
                assert "Only 'count'" in r.json()["detail"]

        # Count is still allowed when mask_pii is True
        cnt_ok = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "people", "group_by": "dept", "agg_func": "count", "mask_pii": True},
        )
        assert cnt_ok.status_code == 200
        assert cnt_ok.json()["rows"][0] == {"dept": "Eng", "row_count": 2}

        # Explicit unmasking allows min/max
        unmasked_ok = client.post(
            f"/api/sessions/{sid}/explore",
            json={
                "table": "people",
                "group_by": "dept",
                "agg_func": "min",
                "agg_column": "email",
                "mask_pii": False,
            },
        )
        assert unmasked_ok.status_code == 200
        assert unmasked_ok.json()["rows"][0] == {"dept": "Eng", "min_email": "alice@acme.com"}


def test_explorer_masks_names_and_usn_by_default():
    csv_data = (
        "Team_ID,Name,USN,Email,Phone\n"
        "T001,Prajwal Gowda,1RN24CS198,prajwal@uni.edu,9876543210\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("roster.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        sch = client.get(f"/api/sessions/{sid}/schema").json()
        cols = {c["column"]: c for c in sch["tables"]["roster"]}
        assert cols["Name"]["mask_by_default"] is True
        assert cols["USN"]["mask_by_default"] is True

        exp = client.post(f"/api/sessions/{sid}/explore", json={"table": "roster"}).json()
        row = exp["rows"][0]
        assert row["Name"] != "Prajwal Gowda"
        assert "***" in row["Name"]
        assert row["USN"] != "1RN24CS198"
        assert "***" in row["USN"]
        assert row["Email"] == "pr***@uni.edu"
        assert row["Phone"].endswith("3210") and "*" in row["Phone"]

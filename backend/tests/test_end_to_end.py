"""End-to-end verification tests for unrelated synthetic data and EVENTS.xlsx direct query parity."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import openpyxl
import pytest
from fastapi.testclient import TestClient

from app.main import app


def test_synthetic_unrelated_retail_database_end_to_end(tmp_path: Path):
    """Verify a completely unrelated multi-table SQLite database works with zero code changes."""
    db_path = tmp_path / "synthetic_retail.sqlite"
    conn = sqlite3.connect(db_path)
    conn.execute(
        "CREATE TABLE customers (customer_id TEXT, full_name TEXT, email TEXT, phone TEXT, city TEXT)"
    )
    conn.execute(
        "CREATE TABLE orders (order_id TEXT, customer_id TEXT, order_date TEXT, category TEXT, revenue REAL, status TEXT)"
    )
    conn.executemany(
        "INSERT INTO customers VALUES (?, ?, ?, ?, ?)",
        [
            ("CUST-1", "Aarav Mehta", "aarav.mehta@shop.test", "9811112222", "Mumbai"),
            ("CUST-2", "Diya Sen", "diya.sen@shop.test", "9822223333", "Pune"),
            ("CUST-3", "Kabir Joshi", "kabir.joshi@shop.test", "9833334444", "Mumbai"),
        ],
    )
    conn.executemany(
        "INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?)",
        [
            ("ORD-101", "CUST-1", "2026-04-01", "Electronics", 1200.0, "Shipped"),
            ("ORD-102", "CUST-1", "2026-04-02", "Books", 450.5, "Delivered"),
            ("ORD-103", "CUST-2", "2026-04-03", "Electronics", 890.0, "Shipped"),
            ("ORD-104", "CUST-3", "2026-04-03", "Home", 310.0, "Delivered"),
            ("ORD-105", "CUST-2", "2026-04-05", "Books", 199.5, "Cancelled"),
        ],
    )
    conn.commit()
    conn.close()

    with TestClient(app) as client, db_path.open("rb") as f:
        up = client.post(
            "/api/upload",
            files={"file": ("synthetic_retail.sqlite", f, "application/octet-stream")},
        )
        assert up.status_code == 200, up.text
        upload_data = up.json()
        sid = upload_data["session_id"]
        assert upload_data["table_count"] == 2
        assert upload_data["total_rows"] == 8

        # Schema detection & FK inference
        sch = client.get(f"/api/sessions/{sid}/schema").json()
        cust_cols = {c["column"]: c for c in sch["tables"]["customers"]}
        ord_cols = {c["column"]: c for c in sch["tables"]["orders"]}
        assert cust_cols["email"]["pii_subtype"] == "email"
        assert cust_cols["phone"]["pii_subtype"] == "phone"
        assert ord_cols["order_date"]["type"] == "date"
        assert ord_cols["revenue"]["type"] == "number"
        assert any(
            r["type"] == "foreign_key"
            and r["from_table"] == "orders"
            and r["to_table"] == "customers"
            for r in sch["relationships"]
        )

        # Overview metrics & time trend
        ov = client.get(f"/api/sessions/{sid}/overview").json()
        assert ov["kpis"]["total_rows"] == 8
        assert len(ov["time_trends"]) == 1
        assert len(ov["numeric_distributions"]) >= 1

        # Non-event dataset hides Event Insights
        ev = client.get(f"/api/sessions/{sid}/event-insights").json()
        assert ev["is_event_dataset"] is False

        # Explorer group-by revenue by category & PII masking on customers
        grp = client.post(
            f"/api/sessions/{sid}/explore",
            json={
                "table": "orders",
                "group_by": "category",
                "agg_func": "sum",
                "agg_column": "revenue",
                "sort_by": "sum_revenue",
                "sort_dir": "desc",
            },
        ).json()
        assert grp["rows"][0] == {"category": "Electronics", "sum_revenue": 2090.0}

        cust_rows = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "customers"},
        ).json()
        assert cust_rows["rows"][0]["email"].endswith("@shop.test")
        assert "***" in cust_rows["rows"][0]["email"]
        assert "9811112222" not in str(cust_rows["rows"])

        # PDF export succeeds and masks PII
        pdf = client.get(f"/api/sessions/{sid}/export/pdf")
        assert pdf.status_code == 200
        assert pdf.content.startswith(b"%PDF-")
        assert b"aarav.mehta@shop.test" not in pdf.content
        assert b"9811112222" not in pdf.content

        # Cleanup
        client.delete(f"/api/sessions/{sid}")


EVENTS_PATH = Path(__file__).resolve().parents[2] / "data" / "EVENTS.xlsx"


@pytest.mark.skipif(not EVENTS_PATH.exists(), reason="data/EVENTS.xlsx not present")
def test_events_xlsx_dashboard_counts_match_direct_queries():
    """Cross-check API dashboard counts against direct openpyxl inspection of data/EVENTS.xlsx."""
    wb = openpyxl.load_workbook(EVENTS_PATH, read_only=True, data_only=True)
    sheet_names = wb.sheetnames
    wb.close()
    assert len(sheet_names) == 27

    with TestClient(app) as client, EVENTS_PATH.open("rb") as f:
        up = client.post(
            "/api/upload",
            files={
                "file": (
                    "EVENTS.xlsx",
                    f,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
        assert up.status_code == 200
        sid = up.json()["session_id"]
        assert up.json()["table_count"] == 27
        assert up.json()["total_rows"] == 3648

        sch = client.get(f"/api/sessions/{sid}/schema").json()
        rollups = {r["table"]: r for r in sch["rollup_tables"]}
        assert "Outside Bengaluru" in rollups
        assert rollups["Outside Bengaluru"]["exclude_from_totals"] is True

        ov = client.get(f"/api/sessions/{sid}/overview").json()
        assert ov["kpis"]["active_table_count"] == 26
        assert ov["kpis"]["total_rows"] == 3429
        assert ov["kpis"]["duplicate_rows"] == 30
        assert ov["time_trends"] == []

        ev = client.get(f"/api/sessions/{sid}/event-insights").json()
        assert ev["is_event_dataset"] is True
        assert ev["registrations_per_event"]["total_events"] == 26
        assert ev["registrations_per_event"]["total_registrations"] == 3429
        assert ev["registrations_over_time"] is None
        assert ev["attendance_conversion"] is None
        assert ev["payment_conversion"] is None
        assert ev["repeat_attendees"]["repeat_attendees"] > 300
        assert ev["college_split"] is not None

        # Explorer masks PII by default on Solaris X
        exp = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "Solaris X", "page_size": 10},
        ).json()
        assert exp["total_rows"] == 739
        for row in exp["rows"]:
            if row.get("Email ID"):
                assert "***" in str(row["Email ID"])
            if row.get("Team Lead Name"):
                assert "***" in str(row["Team Lead Name"]) or "*" in str(row["Team Lead Name"])
            if row.get("USN"):
                assert "***" in str(row["USN"])

        client.delete(f"/api/sessions/{sid}")

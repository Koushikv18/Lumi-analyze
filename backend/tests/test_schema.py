"""Tests for Feature 2: Schema classification, relationship inference, and overrides."""

from __future__ import annotations

import io
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app


def test_schema_classification_all_types():
    csv_data = (
        "order_id,order_date,category,amount,notes,customer_email,contact_phone,customer_name\n"
        "ORD001,2026-01-10,Hardware,250.5,Urgent delivery requested for campus lab,alice@example.com,9876543210,Alice Rao\n"
        "ORD002,2026-01-11,Software,99.0,Standard license renewal for annual term,bob@example.com,9876543211,Bob Verma\n"
        "ORD003,2026-01-12,Hardware,410.0,Include extra power cables in shipment,carol@example.com,9876543212,Carol Nair\n"
        "ORD004,2026-01-13,Services,175.25,On-site setup scheduled next Tuesday morning,dave@example.com,9876543213,Dave Patel\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("orders.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        sch = client.get(f"/api/sessions/{sid}/schema")
        assert sch.status_code == 200
        cols = {c["column"]: c for c in sch.json()["tables"]["orders"]}

        assert cols["order_id"]["type"] == "id"
        assert cols["order_date"]["type"] == "date"
        assert cols["category"]["type"] == "category"
        assert cols["amount"]["type"] == "number"
        assert cols["notes"]["type"] == "text"
        assert cols["customer_email"]["type"] == "personal_data"
        assert cols["customer_email"]["pii_subtype"] == "email"
        assert cols["customer_email"]["mask_by_default"] is True
        assert cols["contact_phone"]["type"] == "personal_data"
        assert cols["contact_phone"]["pii_subtype"] == "phone"
        assert cols["contact_phone"]["mask_by_default"] is True
        assert cols["customer_name"]["type"] == "personal_data"
        assert cols["customer_name"]["pii_subtype"] == "name"

        # Test user override + reset
        upd = client.put(
            f"/api/sessions/{sid}/schema",
            json={
                "column_updates": [
                    {"table": "orders", "column": "notes", "type": "category", "mask_by_default": True}
                ]
            },
        )
        assert upd.status_code == 200
        upd_cols = {c["column"]: c for c in upd.json()["tables"]["orders"]}
        assert upd_cols["notes"]["type"] == "category"
        assert upd_cols["notes"]["overridden"] is True
        assert upd_cols["notes"]["mask_by_default"] is True

        rst = client.put(f"/api/sessions/{sid}/schema", json={"reset_overrides": True})
        assert rst.status_code == 200
        rst_cols = {c["column"]: c for c in rst.json()["tables"]["orders"]}
        assert rst_cols["notes"]["type"] == "text"
        assert rst_cols["notes"]["overridden"] is False


def test_relationship_inference_sqlite(tmp_path: Path):
    db_path = tmp_path / "rel.sqlite"
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE courses (course_id TEXT, title TEXT)")
    conn.execute("CREATE TABLE enrollments (enroll_id TEXT, course_id TEXT, student_email TEXT)")
    conn.executemany(
        "INSERT INTO courses VALUES (?, ?)",
        [("C101", "Databases"), ("C102", "Networks"), ("C103", "ML")],
    )
    conn.executemany(
        "INSERT INTO enrollments VALUES (?, ?, ?)",
        [
            ("E1", "C101", "a@uni.edu"),
            ("E2", "C101", "b@uni.edu"),
            ("E3", "C102", "c@uni.edu"),
            ("E4", "C103", "d@uni.edu"),
        ],
    )
    conn.commit()
    conn.close()

    with TestClient(app) as client, db_path.open("rb") as f:
        up = client.post("/api/upload", files={"file": ("rel.sqlite", f, "application/octet-stream")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        sch = client.get(f"/api/sessions/{sid}/schema").json()
        rels = sch["relationships"]
        assert any(
            r["type"] == "foreign_key"
            and r["from_table"] == "enrollments"
            and r["to_table"] == "courses"
            for r in rels
        )

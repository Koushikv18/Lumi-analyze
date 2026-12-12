"""Tests for Feature 6: PDF export generation and PII masking."""

from __future__ import annotations

import io

from fastapi.testclient import TestClient

from app.main import app


def test_pdf_export_valid_and_masks_pii():
    csv_data = (
        "reg_id,event_name,registered_at,full_name,usn,email,phone,college,attendance,payment_status\n"
        "R1,Workshop — AI,2026-03-01,Secret Person,1RN24CS198,secret.person@example.com,9876543210,Alpha College,Present,Paid\n"
        "R2,Workshop — AI,2026-03-02,Secret Person,1RN24CS198,secret.person@example.com,9876543210,Alpha College,Present,Paid\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("events.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        # Also test event insights matched by USN (when email is absent or via schema override)
        pdf_res = client.get(f"/api/sessions/{sid}/export/pdf")
        assert pdf_res.status_code == 200
        assert pdf_res.headers["content-type"] == "application/pdf"
        content = pdf_res.content
        assert content.startswith(b"%PDF-")
        assert len(content) > 1000
        # Ensure raw email, phone, name, and USN do not leak unmasked into PDF bytes
        assert b"secret.person@example.com" not in content
        assert b"9876543210" not in content
        assert b"Secret Person" not in content
        assert b"1RN24CS198" not in content


def test_pdf_export_masks_student_id_when_no_email():
    csv_data = (
        "event_name,usn,full_name\n"
        "Hackathon,1RN24CS198,Hidden Student\n"
        "Robotics,1RN24CS198,Hidden Student\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("usn_only.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        # Override full_name to category to verify PDF top_categories still masks personal names
        client.put(
            f"/api/sessions/{sid}/schema",
            json={"column_updates": [{"table": "usn_only", "column": "full_name", "type": "category"}]},
        )

        pdf_res = client.get(f"/api/sessions/{sid}/export/pdf")
        assert pdf_res.status_code == 200
        content = pdf_res.content
        assert content.startswith(b"%PDF-")
        assert b"1RN24CS198" not in content
        assert b"Hidden Student" not in content

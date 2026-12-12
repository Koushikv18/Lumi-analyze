"""Tests for Feature 6: PDF export generation and PII masking."""

from __future__ import annotations

import io

from fastapi.testclient import TestClient

from app.main import app


def test_pdf_export_valid_and_masks_pii():
    csv_data = (
        "reg_id,event_name,registered_at,email,phone,college,attendance,payment_status\n"
        "R1,Workshop — AI,2026-03-01,secret.person@example.com,9876543210,Alpha College,Present,Paid\n"
        "R2,Workshop — AI,2026-03-02,secret.person@example.com,9876543210,Alpha College,Present,Paid\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("events.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        pdf_res = client.get(f"/api/sessions/{sid}/export/pdf")
        assert pdf_res.status_code == 200
        assert pdf_res.headers["content-type"] == "application/pdf"
        content = pdf_res.content
        assert content.startswith(b"%PDF-")
        assert len(content) > 1000
        # Ensure raw email and phone do not leak unmasked into PDF bytes
        assert b"secret.person@example.com" not in content
        assert b"9876543210" not in content

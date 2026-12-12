"""Tests for Feature 4: Adaptive event insights and auto-hiding unsupported panels."""

from __future__ import annotations

import io

from fastapi.testclient import TestClient

from app.main import app


def test_full_event_insights_with_dates_attendance_and_payments():
    csv_data = (
        "reg_id,event_name,registered_at,email,college,department,attendance,payment_status,fee_paid\n"
        "R1,Hackathon,2026-02-01,alice@uni.edu,Alpha Tech,CSE,Present,Paid,500\n"
        "R2,Hackathon,2026-02-01,bob@uni.edu,Beta College,ECE,Absent,Paid,500\n"
        "R3,Robotics,2026-02-02,alice@uni.edu,Alpha Tech,CSE,Present,Paid,300\n"
        "R4,Robotics,2026-02-03,carol@uni.edu,Alpha Tech,ISE,Present,Unpaid,0\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("regs.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        res = client.get(f"/api/sessions/{sid}/event-insights")
        assert res.status_code == 200
        ev = res.json()

        assert ev["is_event_dataset"] is True
        assert ev["registrations_per_event"]["total_events"] == 2
        assert ev["registrations_per_event"]["total_registrations"] == 4
        assert ev["registrations_over_time"] is not None
        assert ev["peak_periods"]["top_periods"][0] == {"period": "2026-02-01", "count": 2}
        assert ev["repeat_attendees"]["repeat_attendees"] == 1
        assert ev["repeat_attendees"]["top_repeat_attendees"][0]["masked_id"] == "al***@uni.edu"
        assert ev["college_split"]["top_colleges"][0]["college"] == "Alpha Tech"
        assert ev["department_split"]["departments"][0]["department"] == "CSE"
        assert ev["attendance_conversion"]["attendance_rate_pct"] == 75.0
        assert ev["payment_conversion"]["conversion_rate_pct"] == 75.0
        assert ev["payment_conversion"]["total_revenue"] == 1300.0


def test_non_event_dataset_hides_event_insights():
    csv_data = (
        "sku,product_category,price,stock_qty\n"
        "SKU-100,Electronics,299.99,15\n"
        "SKU-101,Furniture,149.50,8\n"
        "SKU-102,Electronics,89.00,40\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("inventory.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        ev = client.get(f"/api/sessions/{sid}/event-insights").json()
        assert ev["is_event_dataset"] is False
        assert ev["supported_panels"] == []


def test_college_alias_suggestions_require_confirmation_and_merge():
    csv_data = (
        "reg_id,event_name,email,college\n"
        "R1,Hackathon,a@uni.edu,ABCIT\n"
        "R2,Hackathon,b@uni.edu,abcit\n"
        "R3,Hackathon,c@uni.edu,ABC Institute of Technology\n"
        "R4,Hackathon,d@uni.edu,Delta University\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("colleges.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        # Unconfirmed: variants remain separate
        ev_before = client.get(f"/api/sessions/{sid}/event-insights").json()
        assert ev_before["college_split"]["unique_colleges"] == 4

        # Suggestions identify acronym + case cluster without hardcoding
        al = client.get(f"/api/sessions/{sid}/college-aliases").json()
        assert al["has_college_column"] is True
        assert len(al["suggested_merges"]) >= 1
        suggested_variants = {v["value"] for v in al["suggested_merges"][0]["variants"]}
        assert {"ABCIT", "abcit", "ABC Institute of Technology"} <= suggested_variants

        # Confirm merge into 'ABCIT'
        upd = client.put(
            f"/api/sessions/{sid}/college-aliases",
            json={
                "confirm_aliases": {
                    "abcit": "ABCIT",
                    "ABC Institute of Technology": "ABCIT",
                }
            },
        )
        assert upd.status_code == 200
        assert upd.json()["confirmed_aliases"]["abcit"] == "ABCIT"

        ev_after = client.get(f"/api/sessions/{sid}/event-insights").json()
        assert ev_after["college_split"]["unique_colleges"] == 2
        assert ev_after["college_split"]["top_colleges"][0] == {
            "college": "ABCIT",
            "count": 3,
            "pct": 75.0,
        }

"""Tests for Feature 3: Automatic overview metrics, distributions, time trends, and categories."""

from __future__ import annotations

import io

from fastapi.testclient import TestClient

from app.main import app


def test_overview_metrics_and_trends():
    csv_data = (
        "id,created_at,region,spend,email\n"
        "1,2026-01-01,North,100,a@example.com\n"
        "2,2026-01-01,North,200,b@example.com\n"
        "2,2026-01-01,North,200,b@example.com\n"
        "3,2026-01-03,South,,c@example.com\n"
        "4,2026-01-04,West,350,d@example.com\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("sales.csv", io.BytesIO(csv_data), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        ov = client.get(f"/api/sessions/{sid}/overview")
        assert ov.status_code == 200
        body = ov.json()

        assert body["kpis"]["total_rows"] == 5
        assert body["kpis"]["duplicate_rows"] == 1
        assert body["kpis"]["missing_cells"] == 1

        # Time trends
        assert len(body["time_trends"]) == 1
        assert body["time_trends"][0]["column"] == "created_at"
        assert body["time_trends"][0]["series"][0] == {"period": "2026-01-01", "count": 3}

        # Numeric distribution
        assert len(body["numeric_distributions"]) == 1
        dist = body["numeric_distributions"][0]
        assert dist["column"] == "spend"
        assert dist["min"] == 100.0
        assert dist["max"] == 350.0

        # Top categories
        assert len(body["top_categories"]) == 1
        assert body["top_categories"][0]["values"][0] == {"label": "North", "count": 3}

"""Tests for Feature 1: CSV/XLSX/SQLite upload, validation, and session cleanup."""

from __future__ import annotations

import io
import sqlite3
from pathlib import Path

import openpyxl
from fastapi.testclient import TestClient

from app.config import UPLOAD_ROOT
from app.main import app


def test_health():
    with TestClient(app) as client:
        res = client.get("/api/health")
        assert res.status_code == 200
        assert res.json()["status"] == "ok"


def test_upload_csv_and_cleanup():
    csv_bytes = b"id,name,email,score\n1,Alice,alice@example.com,92\n2,Bob,bob@example.com,88\n"
    with TestClient(app) as client:
        res = client.post(
            "/api/upload",
            files={"file": ("scores.csv", io.BytesIO(csv_bytes), "text/csv")},
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["table_count"] == 1
        assert data["total_rows"] == 2
        assert data["tables"][0]["columns"] == ["id", "name", "email", "score"]

        session_dir = UPLOAD_ROOT / data["session_id"]
        assert session_dir.exists()

        del_res = client.delete(f"/api/sessions/{data['session_id']}")
        assert del_res.status_code == 200
        assert not session_dir.exists()


def test_upload_xlsx_with_banner_and_blank_rows():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Workshop"
    ws.append(["", "total=2", "external=1"])
    ws.append(["Reg_ID", "Participant", "Email", "College"])
    ws.append(["W001", "Asha", "asha@example.org", "ABC College"])
    ws.append([None, None, None, None])
    ws.append(["W002", "Ravi", "ravi@example.org", "XYZ College"])
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    with TestClient(app) as client:
        res = client.post(
            "/api/upload",
            files={
                "file": (
                    "workshop.xlsx",
                    buf,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["table_count"] == 1
        t = data["tables"][0]
        assert t["name"] == "Workshop"
        assert t["row_count"] == 2
        assert t["header_row_index"] == 2
        assert t["blank_rows_removed"] == 1
        assert t["columns"] == ["Reg_ID", "Participant", "Email", "College"]


def test_upload_sqlite_readonly(tmp_path: Path):
    db_path = tmp_path / "sample.sqlite"
    conn = sqlite3.connect(db_path)
    conn.execute("CREATE TABLE orders (order_id INTEGER, customer TEXT, amount REAL)")
    conn.execute("INSERT INTO orders VALUES (1, 'Acme', 120.5)")
    conn.commit()
    conn.close()

    with TestClient(app) as client, db_path.open("rb") as f:
        res = client.post("/api/upload", files={"file": ("sample.sqlite", f, "application/octet-stream")})
        assert res.status_code == 200, res.text
        data = res.json()
        assert data["format"] == "SQLite"
        assert data["tables"][0]["name"] == "orders"
        assert data["tables"][0]["row_count"] == 1


def test_reject_bad_files():
    with TestClient(app) as client:
        # Unsupported extension
        r1 = client.post("/api/upload", files={"file": ("bad.json", b"{}", "application/json")})
        assert r1.status_code == 400
        assert "Unsupported file type" in r1.json()["detail"]

        # Empty file
        r2 = client.post("/api/upload", files={"file": ("empty.csv", b"", "text/csv")})
        assert r2.status_code == 400
        assert "empty" in r2.json()["detail"].lower()

        # Binary bytes in CSV
        r3 = client.post("/api/upload", files={"file": ("fake.csv", b"\x00\x01\x02\x03", "text/csv")})
        assert r3.status_code == 400
        assert "binary" in r3.json()["detail"].lower()

        # Invalid XLSX signature
        r4 = client.post("/api/upload", files={"file": ("fake.xlsx", b"not-a-zip", "application/octet-stream")})
        assert r4.status_code == 400
        assert "Invalid XLSX" in r4.json()["detail"]

        # Invalid SQLite signature
        r5 = client.post("/api/upload", files={"file": ("fake.db", b"not-sqlite", "application/octet-stream")})
        assert r5.status_code == 400
        assert "Invalid SQLite" in r5.json()["detail"]


def test_numeric_phone_and_id_with_blanks_strips_dot_zero():
    csv_bytes = (
        "reg_id,phone,amount\n"
        "1001,9876543210,150.5\n"
        "1002,,200.0\n"
        ",9123456789,300.25\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post("/api/upload", files={"file": ("phones.csv", io.BytesIO(csv_bytes), "text/csv")})
        assert up.status_code == 200
        sid = up.json()["session_id"]

        exp = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "phones", "mask_pii": False},
        ).json()
        phones = [r["phone"] for r in exp["rows"]]
        reg_ids = [r["reg_id"] for r in exp["rows"]]
        assert phones == ["9876543210", None, "9123456789"]
        assert reg_ids == ["1001", "1002", None]
        for v in phones + reg_ids:
            if v is not None:
                assert ".0" not in str(v)


def test_forward_fill_team_ids_stops_at_blanks_and_skips_status_text():
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Teams"
    ws.append(["Team_ID", "Name", "USN"])
    ws.append(["CYEE001 - change in team -", "Alice", "1RN24CS001"])
    ws.append(["done", "Bob", None])
    ws.append([None, "Carol", None])
    ws.append([None, None, None])  # blank separator row resets block!
    ws.append([None, "Orphan", "1RN24CS099"])
    ws.append(["CYEE002", "Dave", "1RN24CS004"])
    ws.append([None, "Eve", "1RN24CS005"])

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)

    with TestClient(app) as client:
        up = client.post(
            "/api/upload",
            files={
                "file": (
                    "teams.xlsx",
                    buf,
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                )
            },
        )
        assert up.status_code == 200
        sid = up.json()["session_id"]

        exp = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "Teams", "mask_pii": False},
        ).json()
        rows = exp["rows"]
        # Row 0: CYEE001 - change in team - (team ID intact)
        assert rows[0]["Team_ID"].startswith("CYEE001")
        # Row 1: status 'done' preserved, not overwritten and not propagated
        assert rows[1]["Team_ID"] == "done"
        # Row 2: blank inside CYEE001 block -> filled with CYEE001 (not 'done')
        assert rows[2]["Team_ID"] == "CYEE001"
        # Row 3: after blank separator row -> NOT filled!
        assert rows[3]["Team_ID"] is None
        # Row 4 & 5: second block filled with CYEE002
        assert rows[4]["Team_ID"] == "CYEE002"
        assert rows[5]["Team_ID"] == "CYEE002"
        # Non-team column USN was NOT forward-filled
        assert rows[1]["USN"] is None
        assert rows[2]["USN"] is None

"""Phase 1 tests: declared PKs/FKs/views, non-phone ISBN/order numbers, and CSV dialect detection + preview."""

from __future__ import annotations

import io
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app.main import app


def test_sqlite_declared_pks_fks_and_views_take_precedence(tmp_path: Path):
    db_path = tmp_path / "declared_meta.sqlite"
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute(
        "CREATE TABLE authors (author_id INTEGER PRIMARY KEY, name TEXT NOT NULL)"
    )
    conn.execute(
        "CREATE TABLE books ("
        "isbn TEXT PRIMARY KEY, "
        "title TEXT NOT NULL, "
        "author_id INTEGER NOT NULL, "
        "FOREIGN KEY(author_id) REFERENCES authors(author_id)"
        ")"
    )
    conn.execute(
        "CREATE VIEW book_catalog AS "
        "SELECT b.isbn, b.title, a.name AS author_name "
        "FROM books b JOIN authors a ON b.author_id = a.author_id"
    )
    conn.executemany(
        "INSERT INTO authors VALUES (?, ?)",
        [(1, "Donald Knuth"), (2, "Barbara Liskov")],
    )
    conn.executemany(
        "INSERT INTO books VALUES (?, ?, ?)",
        [
            ("9780201896831", "The Art of Computer Programming", 1),
            ("9780201616224", "Program Development in Java", 2),
        ],
    )
    conn.commit()
    conn.close()

    with TestClient(app) as client, db_path.open("rb") as f:
        up = client.post(
            "/api/upload",
            files={"file": ("declared_meta.sqlite", f, "application/octet-stream")},
        )
        assert up.status_code == 200, up.text
        up_json = up.json()
        sid = up_json["session_id"]

        by_name = {t["name"]: t for t in up_json["tables"]}
        assert by_name["authors"]["object_type"] == "table"
        assert by_name["authors"]["primary_keys"] == ["author_id"]
        assert by_name["books"]["primary_keys"] == ["isbn"]
        assert by_name["book_catalog"]["object_type"] == "view"

        sch = client.get(f"/api/sessions/{sid}/schema").json()
        assert sch["relationship_source"] == "declared"
        assert sch["table_objects"]["book_catalog"]["object_type"] == "view"

        author_cols = {c["column"]: c for c in sch["tables"]["authors"]}
        assert author_cols["author_id"]["is_primary_key"] is True
        assert author_cols["author_id"]["key_source"] == "declared"
        assert author_cols["author_id"]["type"] == "id"

        # Declared FK present, no heuristic duplicate/extra FKs invented
        rels = sch["relationships"]
        assert len(rels) == 1
        assert rels[0]["source"] == "declared"
        assert rels[0]["from_table"] == "books"
        assert rels[0]["from_column"] == "author_id"
        assert rels[0]["to_table"] == "authors"
        assert rels[0]["to_column"] == "author_id"
        assert rels[0]["overlap_count"] == 2


def test_isbn_order_numbers_and_long_numbers_not_flagged_as_phone():
    csv_data = (
        "isbn_13,isbn_10,order_number,tracking_code,population,contact_phone\n"
        "9780131103627,0131103628,1000000001,998877665544,12500000,+91 9876543210\n"
        "9780201633610,0201633612,1000000002,998877665545,8400000,+91 9876543211\n"
        "9780132350884,0132350882,1000000003,998877665546,6200000,+91 9876543212\n"
        "9780262033848,0262033844,1000000004,998877665547,4100000,+91 9876543213\n"
    ).encode("utf-8")

    with TestClient(app) as client:
        up = client.post(
            "/api/upload",
            files={"file": ("catalog.csv", io.BytesIO(csv_data), "text/csv")},
        )
        assert up.status_code == 200, up.text
        sid = up.json()["session_id"]

        sch = client.get(f"/api/sessions/{sid}/schema").json()
        cols = {c["column"]: c for c in sch["tables"]["catalog"]}

        assert cols["isbn_13"]["type"] == "id"
        assert cols["isbn_13"]["pii_subtype"] is None
        assert cols["isbn_10"]["type"] == "id"
        assert cols["isbn_10"]["pii_subtype"] is None
        assert cols["order_number"]["type"] == "id"
        assert cols["order_number"]["pii_subtype"] is None
        assert cols["tracking_code"]["type"] == "id"
        assert cols["tracking_code"]["pii_subtype"] is None
        assert cols["population"]["type"] == "number"
        assert cols["population"]["pii_subtype"] is None
        assert cols["contact_phone"]["type"] == "personal_data"
        assert cols["contact_phone"]["pii_subtype"] == "phone"

        # Explorer must NOT mask ISBN or order numbers as phones
        exp = client.post(
            f"/api/sessions/{sid}/explore",
            json={"table": "catalog"},
        ).json()
        row0 = exp["rows"][0]
        assert row0["isbn_13"] == "9780131103627"
        assert row0["order_number"] == "1000000001"
        assert "*" in str(row0["contact_phone"])


def test_semicolon_csv_decimal_comma_dayfirst_dates_and_preview_reparse():
    # Latin-1 / Windows-1252 encoded semicolon CSV with European decimal commas & DD/MM/YYYY dates
    csv_text = (
        "order_id;order_date;city;amount\n"
        "O1;25/12/2025;München;1.234,50\n"
        "O2;31/01/2026;Zürich;250,75\n"
        "O3;02/02/2026;Köln;99,25\n"
    )
    csv_bytes = csv_text.encode("cp1252")

    with TestClient(app) as client:
        up = client.post(
            "/api/upload?preview=true",
            files={"file": ("eu_orders.csv", io.BytesIO(csv_bytes), "text/csv")},
        )
        assert up.status_code == 200, up.text
        body = up.json()
        sid = body["session_id"]

        assert body["requires_csv_confirmation"] is True
        preview = body["csv_preview"]
        assert preview["options"]["delimiter"] == ";"
        assert preview["options"]["decimal"] == ","
        assert preview["options"]["thousands"] == "."
        assert preview["options"]["dayfirst"] is True
        assert preview["preview_rows"][0]["amount"] == 1234.5
        assert preview["preview_rows"][0]["city"] == "München"

        # Overview parses day-first dates accurately (25/12/2025 -> 2025-12-25)
        ov = client.get(f"/api/sessions/{sid}/overview").json()
        assert len(ov["time_trends"]) == 1
        assert ov["time_trends"][0]["min_date"] == "2025-12-25"
        assert ov["time_trends"][0]["max_date"] == "2026-02-02"
        assert ov["numeric_distributions"][0]["max"] == 1234.5

        # User can override CSV parse options via reparse-csv
        rep = client.post(
            f"/api/sessions/{sid}/reparse-csv",
            json={
                "delimiter": ";",
                "encoding": "cp1252",
                "decimal": ",",
                "thousands": ".",
                "dayfirst": False,
                "has_header": True,
            },
        )
        assert rep.status_code == 200
        assert rep.json()["csv_preview"]["options"]["dayfirst"] is False

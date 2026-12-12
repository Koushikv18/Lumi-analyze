import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import * as XLSX from "xlsx";

import { ingestUploadedBytes, loadCsvFromBytes } from "../engine/ingestion";
import {
  maskEmail,
  maskName,
  maskPersonalValue,
  maskPhone,
  maskStudentId,
  validateExtension,
  validateFileSizeForDevice,
  validateMagicBytes,
} from "../engine/security";

describe("Security validation and PII masking", () => {
  it("validates allowed extensions and rejects unsafe formats", () => {
    expect(validateExtension("data.csv")).toBe(".csv");
    expect(validateExtension("report.XLSX")).toBe(".xlsx");
    expect(validateExtension("records.json")).toBe(".json");
    expect(validateExtension("events.parquet")).toBe(".parquet");
    expect(validateExtension("campus.sqlite")).toBe(".sqlite");
    expect(() => validateExtension("dump.sql")).toThrow();
    expect(() => validateExtension("script.exe")).toThrow();
  });

  it("rejects empty files and oversized files with clear device message", () => {
    expect(() => validateFileSizeForDevice(0)).toThrow(/empty/i);
    expect(() => validateFileSizeForDevice(300 * 1024 * 1024)).toThrow(/too large/i);
  });

  it("validates magic bytes per file type", () => {
    const badXlsx = new TextEncoder().encode("not-a-zip");
    expect(() => validateMagicBytes(badXlsx, ".xlsx")).toThrow(/signature/i);

    const badSqlite = new TextEncoder().encode("not-sqlite");
    expect(() => validateMagicBytes(badSqlite, ".sqlite")).toThrow(/SQLite format 3/i);

    const badParquet = new TextEncoder().encode("PAR0____PAR0");
    expect(() => validateMagicBytes(badParquet, ".parquet")).toThrow(/PAR1/i);

    const binaryCsv = new Uint8Array([0x61, 0x00, 0x62]);
    expect(() => validateMagicBytes(binaryCsv, ".csv")).toThrow(/NUL bytes/i);
  });

  it("masks email, phone, name, and student ID while sparing ISBN/order values", () => {
    expect(maskEmail("alice.smith@example.edu")).toBe("al***@example.edu");
    expect(maskPhone("+91 9876543210")).toMatch(/\*{4,}3210$/);
    expect(maskName("Aarav Sharma")).toBe("Aa*** Sh***");
    expect(maskStudentId("1RN23CS001")).toBe("1R***01");
    expect(maskPersonalValue("9780131103627", "isbn_13")).toBe("9780131103627");
    expect(maskPersonalValue("1000000001", "order_number")).toBe("1000000001");
  });
});

describe("Ingestion: CSV, XLSX, JSON, SQLite", () => {
  it("detects semicolon CSV delimiter, decimal commas, dayfirst dates, and preserves no-.0 phone numbers", async () => {
    const csvText =
      "Order Date;Amount;Phone;Notes\n" +
      "14/03/2026;1.250,50;9876543210;First\n" +
      "15/03/2026;420,75;;Blank phone row\n" +
      "16/03/2026;99,25;9845011223;Third\n";
    const bytes = new TextEncoder().encode(csvText);

    const { ingest, csvPreview } = await ingestUploadedBytes(bytes, "sales_eu.csv");
    expect(csvPreview).not.toBeNull();
    expect(csvPreview!.options.delimiter).toBe(";");
    expect(csvPreview!.options.decimal).toBe(",");
    expect(csvPreview!.options.thousands).toBe(".");
    expect(csvPreview!.options.dayfirst).toBe(true);

    const rows = ingest.tables["sales_eu"].rows;
    expect(rows.length).toBe(3);
    expect(rows[0]["Amount"]).toBe(1250.5);
    expect(rows[1]["Amount"]).toBe(420.75);
    // Numeric phone column with blanks has no trailing ".0"
    expect(rows[0]["Phone"]).toBe("9876543210");
    expect(rows[1]["Phone"]).toBeNull();

    // Reparse with overridden options works cleanly
    const reparsed = loadCsvFromBytes(bytes, "sales_eu.csv", {
      ...csvPreview!.options,
      has_header: false,
    });
    expect(reparsed.metas[0].columns[0]).toBe("Column 1");
  });

  it("handles XLSX banners, stops forward-fill at blank rows, strips phone .0, and ignores status text", async () => {
    const wb = XLSX.utils.book_new();
    const aoa = [
      ["Annual Fest Banner"],
      ["Exported from Admin"],
      [],
      ["Team ID", "Participant Name", "Phone", "Payment Status"],
      ["TM-01", "Aarav", 9876543210.0, "Paid"],
      [null, "Diya", null, "done"],
      [],
      [null, "Lonely Row After Blank", 9845011223.0, "Paid"],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Registrations");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);

    const { ingest } = await ingestUploadedBytes(bytes, "events.xlsx");
    const meta = ingest.metas[0];
    expect(meta.header_row_index).toBe(4);
    expect(meta.banner_summary.length).toBeGreaterThanOrEqual(2);
    expect(meta.blank_rows_removed).toBe(1);

    const rows = ingest.tables["Registrations"].rows;
    expect(rows[0]["Team ID"]).toBe("TM-01");
    expect(rows[1]["Team ID"]).toBe("TM-01"); // Forward-filled inside block
    expect(rows[2]["Team ID"]).toBeNull(); // Stopped at blank row!
    expect(rows[0]["Phone"]).toBe("9876543210");
    expect(rows[2]["Phone"]).toBe("9845011223");
  });

  it("flattens nested JSON and supports multi-table JSON objects and JSONL", async () => {
    const jsonBytes = new TextEncoder().encode(
      JSON.stringify({
        events: [{ id: 1, title: "Hackathon", meta: { room: "Hall A" } }],
        attendees: [{ id: 10, event_id: 1, user: { name: "Alice" }, tags: ["ai", "ml"] }],
      })
    );
    const { ingest } = await ingestUploadedBytes(jsonBytes, "bundle.json");
    expect(Object.keys(ingest.tables)).toEqual(["events", "attendees"]);
    expect(ingest.tables["events"].rows[0]["meta.room"]).toBe("Hall A");
    expect(ingest.tables["attendees"].rows[0]["tags"]).toBe("ai, ml");

    const jsonlBytes = new TextEncoder().encode('{"a":1,"b":"x"}\n{"a":2,"b":"y"}\n');
    const res2 = await ingestUploadedBytes(jsonlBytes, "stream.json");
    expect(res2.ingest.tables["stream"].rows.length).toBe(2);
  });

  it("reads SQLite tables, views, declared primary keys, and declared foreign keys via sql.js", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run("CREATE TABLE authors (author_id INTEGER PRIMARY KEY, name TEXT NOT NULL);");
    db.run(
      "CREATE TABLE books (isbn TEXT PRIMARY KEY, title TEXT NOT NULL, author_id INTEGER, FOREIGN KEY(author_id) REFERENCES authors(author_id));"
    );
    db.run(
      "CREATE VIEW book_catalog AS SELECT b.isbn, b.title, a.name AS author_name FROM books b JOIN authors a ON b.author_id = a.author_id;"
    );
    db.run("INSERT INTO authors VALUES (1, 'Donald Knuth'), (2, 'Barbara Liskov');");
    db.run(
      "INSERT INTO books VALUES ('9780201896831', 'TAOCP', 1), ('9780201616224', 'CLU', 2);"
    );
    const sqliteBytes = db.export();
    db.close();

    const { ingest } = await ingestUploadedBytes(sqliteBytes, "library.sqlite");
    const byName = Object.fromEntries(ingest.metas.map((m) => [m.name, m]));
    expect(byName["authors"].object_type).toBe("table");
    expect(byName["authors"].primary_keys).toEqual(["author_id"]);
    expect(byName["books"].primary_keys).toEqual(["isbn"]);
    expect(byName["book_catalog"].object_type).toBe("view");
    expect(ingest.declaredFks).toEqual([
      {
        from_table: "books",
        from_column: "author_id",
        to_table: "authors",
        to_column: "author_id",
      },
    ]);
  });
});

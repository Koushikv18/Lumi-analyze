import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";

import { computeEventInsights } from "../engine/analyticsEvents";
import { computeOverviewMetrics } from "../engine/analyticsOverview";
import { buildSyntheticDemoXlsxBytes } from "../engine/demoDataset";
import { ingestUploadedBytes } from "../engine/ingestion";
import { generatePdfReportBytes, scrubPiiAndUnicode } from "../engine/pdfReport";
import { inferSchemaAndRelationships } from "../engine/schemaDetector";

describe("Schema detection, overview metrics, event insights, and PDF report", () => {
  it("prioritizes SQLite declared PKs/FKs/views over heuristic inference", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    db.run("CREATE TABLE authors (author_id INTEGER PRIMARY KEY, name TEXT);");
    db.run(
      "CREATE TABLE books (isbn TEXT PRIMARY KEY, title TEXT, author_id INTEGER, FOREIGN KEY(author_id) REFERENCES authors(author_id));"
    );
    db.run("CREATE VIEW book_catalog AS SELECT b.isbn, b.title, a.name AS author_name FROM books b JOIN authors a ON b.author_id = a.author_id;");
    db.run("INSERT INTO authors VALUES (1, 'Donald Knuth'), (2, 'Barbara Liskov');");
    db.run("INSERT INTO books VALUES ('9780201896831', 'TAOCP', 1), ('9780201616224', 'CLU', 2);");
    const sqliteBytes = db.export();
    db.close();

    const { ingest } = await ingestUploadedBytes(sqliteBytes, "library.sqlite");
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, ingest.declaredFks);

    expect(schema.relationship_source).toBe("declared");
    expect(schema.table_objects?.book_catalog.object_type).toBe("view");
    const authorIdCol = schema.tables.authors.find((c) => c.column === "author_id")!;
    expect(authorIdCol.is_primary_key).toBe(true);
    expect(authorIdCol.key_source).toBe("declared");
    expect(authorIdCol.type).toBe("id");

    expect(schema.relationships).toHaveLength(1);
    expect(schema.relationships[0].source).toBe("declared");
    expect(schema.relationships[0].overlap_count).toBe(2);
  });

  it("never classifies ISBNs, order numbers, tracking codes, or populations as phone numbers", async () => {
    const csv =
      "isbn_13,isbn_10,order_number,tracking_code,population,contact_phone\n" +
      "9780131103627,0131103628,1000000001,998877665544,12500000,+91 9876543210\n" +
      "9780201633610,0201633612,1000000002,998877665545,8400000,+91 9876543211\n" +
      "9780132350884,0132350882,1000000003,998877665546,6200000,+91 9876543212\n" +
      "9780262033848,0262033844,1000000004,998877665547,4100000,+91 9876543213\n";
    const { ingest } = await ingestUploadedBytes(new TextEncoder().encode(csv), "catalog.csv");
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const byCol = Object.fromEntries(schema.tables.catalog.map((c) => [c.column, c]));

    expect(byCol.isbn_13.pii_subtype).not.toBe("phone");
    expect(byCol.isbn_10.pii_subtype).not.toBe("phone");
    expect(byCol.order_number.pii_subtype).not.toBe("phone");
    expect(byCol.tracking_code.pii_subtype).not.toBe("phone");
    expect(byCol.population.type).toBe("number");
    expect(byCol.population.pii_subtype).not.toBe("phone");
    expect(byCol.contact_phone.type).toBe("personal_data");
    expect(byCol.contact_phone.pii_subtype).toBe("phone");

    // General unrelated catalog disables event insights cleanly
    const events = computeEventInsights(ingest.tables, ingest.metas, schema);
    expect(events.is_event_dataset).toBe(false);
    expect(events.supported_panels).toEqual([]);
  });

  it("analyzes synthetic demo workbook end-to-end: rollup exclusion, repeat attendees, masked PDF", async () => {
    const demo = buildSyntheticDemoXlsxBytes();
    const { ingest } = await ingestUploadedBytes(demo.bytes, demo.filename);
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);

    expect(schema.rollup_tables.some((r) => r.table === "Verified Rollup")).toBe(true);

    const overview = computeOverviewMetrics(ingest.tables, ingest.metas, schema);
    expect(overview.kpis.active_table_count).toBe(2);
    expect(overview.kpis.total_table_count).toBe(3);
    expect(overview.excluded_rollups).toContain("Verified Rollup");
    expect(overview.kpis.total_rows).toBe(15); // 10 Hackathon + 5 Workshops

    const events = computeEventInsights(ingest.tables, ingest.metas, schema);
    expect(events.is_event_dataset).toBe(true);
    expect(events.repeat_attendees?.matched_by).toBe("email");
    expect(events.repeat_attendees?.repeat_attendees).toBeGreaterThanOrEqual(3);
    expect(events.repeat_attendees?.top_repeat_attendees[0].masked_id).toContain("***@");
    expect(events.attendance_conversion).not.toBeNull();
    expect(events.payment_conversion?.total_revenue).toBeGreaterThan(0);

    // PDF report scrubbing and valid %PDF header
    expect(scrubPiiAndUnicode("Contact: alice@example.edu or 1RN23CS001")).toBe(
      "Contact: al***@example.edu or 1R***01"
    );
    const pdfBytes = generatePdfReportBytes(
      demo.filename,
      "Excel (.xlsx)",
      schema,
      overview,
      events
    );
    const header = new TextDecoder("latin1").decode(pdfBytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });
});

import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";

import { computeEventInsights } from "../engine/analyticsEvents";
import { computeOverviewMetrics } from "../engine/analyticsOverview";
import { buildStorySummary } from "../engine/analyticsStory";
import { buildSyntheticDemoXlsxBytes } from "../engine/demoDataset";
import { ingestUploadedBytes } from "../engine/ingestion";
import { generatePdfReportBytes, scrubPiiAndUnicode } from "../engine/pdfReport";
import { inferSchemaAndRelationships } from "../engine/schemaDetector";
import { createTestDuckDBSession } from "./duckdbTestHelper";

describe("Schema detection, Story totals, event insights, and PDF report", () => {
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

    const events = computeEventInsights(ingest.tables, ingest.metas, schema);
    expect(events.is_event_dataset).toBe(false);
    expect(events.supported_panels).toEqual([]);
  });

  it("matches direct DuckDB SQL queries on demo dataset totals, findings, and Story PDF", async () => {
    const demo = buildSyntheticDemoXlsxBytes();
    const { ingest } = await ingestUploadedBytes(demo.bytes, demo.filename);
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const overview = computeOverviewMetrics(ingest.tables, ingest.metas, schema);
    const events = computeEventInsights(ingest.tables, ingest.metas, schema);
    const story = buildStorySummary(ingest.tables, ingest.metas, schema, overview, events);

    // Direct DuckDB-WASM SQL query verification against active demo sheets
    const duck = await createTestDuckDBSession();
    try {
      duck.registerTables(ingest.tables);

      const regRows = await duck.query(
        `SELECT COUNT(*) AS c FROM (SELECT "Email" FROM "hackathon" UNION ALL SELECT "Email" FROM "workshops")`
      );
      const distinctPeopleRows = await duck.query(
        `SELECT COUNT(DISTINCT LOWER(TRIM("Email"))) AS c FROM (SELECT "Email" FROM "hackathon" UNION ALL SELECT "Email" FROM "workshops")`
      );
      const distinctTeamsRows = await duck.query(
        `SELECT (SELECT COUNT(DISTINCT "Team ID") FROM "hackathon") + (SELECT COUNT(DISTINCT "Reg ID") FROM "workshops") AS c`
      );
      const distinctEventsRows = await duck.query(
        `SELECT COUNT(DISTINCT ev) AS c FROM (SELECT "Event Name" AS ev FROM "hackathon" UNION ALL SELECT "Workshop Track" AS ev FROM "workshops")`
      );

      expect(story.totals.registrations).toBe(Number(regRows[0].c));
      expect(story.totals.people).toBe(Number(distinctPeopleRows[0].c));
      expect(story.totals.teams).toBe(Number(distinctTeamsRows[0].c));
      expect(story.totals.events).toBe(Number(distinctEventsRows[0].c));
      expect(story.totals.colleges).toBe(events.college_split?.unique_colleges ?? null);
      expect(story.totals.excluded_summary_sheets).toContain("Verified Rollup");

      expect(story.findings.length).toBeGreaterThanOrEqual(3);
      expect(story.findings.length).toBeLessThanOrEqual(5);
      // Teams differ from participants on AI Hackathon (TM-101 has 2 participants)
      const evFinding = story.findings.find((f) => f.id === "events");
      expect(evFinding?.show_legend).toBe(true);
      expect(evFinding?.secondary_label).toBe("Teams");
    } finally {
      duck.close();
    }

    expect(scrubPiiAndUnicode("Contact: alice@example.edu or 1RN23CS001")).toBe(
      "Contact: al***@example.edu or 1R***01"
    );
    const pdfBytes = generatePdfReportBytes(
      demo.filename,
      "Excel (.xlsx)",
      schema,
      overview,
      events,
      story
    );
    const header = new TextDecoder("latin1").decode(pdfBytes.slice(0, 5));
    expect(header).toBe("%PDF-");
  });

  it("hides team series and legend when team count equals participant count", async () => {
    const csv =
      "Team ID,Email,Event,Registration Date\n" +
      "T1,a@example.edu,Hackathon,2026-03-01\n" +
      "T2,b@example.edu,Hackathon,2026-03-02\n" +
      "T3,c@example.edu,Workshop,2026-03-03\n";
    const { ingest } = await ingestUploadedBytes(new TextEncoder().encode(csv), "solo_events.csv");
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const overview = computeOverviewMetrics(ingest.tables, ingest.metas, schema);
    const events = computeEventInsights(ingest.tables, ingest.metas, schema);
    const story = buildStorySummary(ingest.tables, ingest.metas, schema, overview, events);

    expect(story.totals.teams_equal_people).toBe(true);
    const evFinding = story.findings.find((f) => f.id === "events")!;
    expect(evFinding.show_legend).toBe(false);
    expect(evFinding.secondary_label).toBeNull();
    expect(evFinding.data[0].secondary_value).toBeUndefined();
  });
});

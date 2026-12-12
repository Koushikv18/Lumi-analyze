import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { computeEventInsights } from "../engine/analyticsEvents";
import { computeOverviewMetrics } from "../engine/analyticsOverview";
import { DuckDBSession } from "../engine/duckdbEngine";
import { queryTableExplorer } from "../engine/explorer";
import { ingestUploadedBytes } from "../engine/ingestion";
import { inferSchemaAndRelationships } from "../engine/schemaDetector";
import { createTestDuckDBSession } from "./duckdbTestHelper";
import parityFixture from "./parityFixture.json";

function b64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(b64, "base64"));
}

describe("Python backend <-> TypeScript WASM parity checks", () => {
  let duck: DuckDBSession;

  beforeAll(async () => {
    duck = await createTestDuckDBSession();
  });

  afterAll(() => {
    duck?.close();
  });

  it("matches Python backend on semicolon decimal-comma dayfirst CSV", async () => {
    const py = parityFixture.csv_parity;
    const { ingest } = await ingestUploadedBytes(
      new TextEncoder().encode(py.csv_text),
      "sales_eu.csv"
    );
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, ingest.declaredFks);
    const ov = computeOverviewMetrics(ingest.tables, ingest.metas, schema);

    expect(ingest.metas[0].row_count).toBe(py.row_count);
    expect(ingest.metas[0].dayfirst).toBe(py.dayfirst);
    expect(ov.kpis.total_rows).toBe(py.total_rows);
    expect(ov.kpis.missing_cells).toBe(py.missing_cells);
    expect(ov.kpis.duplicate_rows).toBe(py.duplicate_rows);

    const amountDist = ov.numeric_distributions.find((d) => d.column === "Amount")!;
    expect(amountDist.min).toBe(py.amount_min);
    expect(amountDist.max).toBe(py.amount_max);
    expect(amountDist.mean).toBe(py.amount_mean);
  });

  it("matches Python backend on multi-sheet event XLSX (KPIs, rollups, events, masked explorer)", async () => {
    const py = parityFixture.xlsx_parity;
    const { ingest } = await ingestUploadedBytes(b64ToBytes(py.xlsx_b64), "events_parity.xlsx");
    duck.registerTables(ingest.tables);

    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, ingest.declaredFks);
    const ov = computeOverviewMetrics(ingest.tables, ingest.metas, schema);
    const ev = computeEventInsights(ingest.tables, ingest.metas, schema);
    const exp = await queryTableExplorer(duck, {
      table: ingest.tables.Hackathon,
      schemaCols: schema.tables.Hackathon,
      maskPii: true,
    });

    expect(ov.excluded_rollups).toEqual(py.excluded_rollups);
    expect(ov.kpis.active_table_count).toBe(py.kpis.active_table_count);
    expect(ov.kpis.total_table_count).toBe(py.kpis.total_table_count);
    expect(ov.kpis.total_rows).toBe(py.kpis.total_rows);
    expect(ov.kpis.duplicate_rows).toBe(py.kpis.duplicate_rows);

    expect(ev.repeat_attendees?.unique_attendees).toBe(py.repeat_attendees.unique_attendees);
    expect(ev.repeat_attendees?.repeat_attendees).toBe(py.repeat_attendees.repeat_attendees);
    expect(ev.attendance_conversion?.attended).toBe(py.attendance_conversion.attended);
    expect(ev.attendance_conversion?.absent).toBe(py.attendance_conversion.absent);
    expect(ev.payment_conversion?.paid).toBe(py.payment_conversion.paid);
    expect(ev.payment_conversion?.unpaid).toBe(py.payment_conversion.unpaid);
    expect(ev.payment_conversion?.total_revenue).toBe(py.payment_conversion.total_revenue);
    expect(ev.college_split?.unique_colleges).toBe(py.college_split.unique_colleges);
    expect(ev.college_split?.top_colleges).toEqual(py.college_split.top_colleges);

    expect(exp.rows[0]["Team ID"]).toBe(py.explorer_first_row_masked["Team ID"]);
    expect(exp.rows[0]["Participant Name"]).toBe(
      py.explorer_first_row_masked["Participant Name"]
    );
    expect(exp.rows[0]["Email"]).toBe(py.explorer_first_row_masked["Email"]);
    expect(exp.rows[0]["USN"]).toBe(py.explorer_first_row_masked["USN"]);
    expect(exp.rows[0]["Phone"]).toBe(py.explorer_first_row_masked["Phone"]);
  });

  it("matches Python backend on SQLite declared PKs, FKs, and views", async () => {
    const py = parityFixture.sqlite_parity;
    const { ingest } = await ingestUploadedBytes(b64ToBytes(py.sqlite_b64), "lib.sqlite");
    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, ingest.declaredFks);

    expect(schema.relationship_source).toBe(py.relationship_source);
    expect(schema.relationships.length).toBe(py.relationships_count);
    expect(schema.table_objects?.book_catalog.object_type).toBe(py.book_catalog_type);
  });
});

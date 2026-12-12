import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DuckDBSession } from "../engine/duckdbEngine";
import { queryTableExplorer } from "../engine/explorer";
import { ingestUploadedBytes } from "../engine/ingestion";
import { inferSchemaAndRelationships } from "../engine/schemaDetector";
import { createTestDuckDBSession } from "./duckdbTestHelper";
import parityFixture from "./parityFixture.json";

describe("Explorer & Parquet on real DuckDB-WASM", () => {
  let session: DuckDBSession;

  beforeAll(async () => {
    session = await createTestDuckDBSession();
  });

  afterAll(() => {
    session?.close();
  });

  it("supports search, filters, sort, group-by, PII masking, and blocks min/max on protected columns", async () => {
    const csv =
      "Name,Email,Phone,USN,College,Score\n" +
      "Aarav Sharma,aarav@example.edu,+91 9876543210,1RN23CS001,RNSIT,92\n" +
      "Diya Nair,diya@example.edu,+91 9876543211,1RN23IS002,RNSIT,88\n" +
      "Rohan Verma,rohan@example.edu,+91 9845011223,1BM22CS042,BMSCE,79\n";

    const { ingest } = await ingestUploadedBytes(new TextEncoder().encode(csv), "students.csv");
    session.registerTables(ingest.tables);

    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const dt = ingest.tables.students;
    const cols = schema.tables.students;

    // 1. Default masked rows
    const rowRes = await queryTableExplorer(session, {
      table: dt,
      schemaCols: cols,
      sortBy: "Score",
      sortDir: "desc",
      maskPii: true,
    });
    expect(rowRes.total_rows).toBe(3);
    expect(rowRes.rows[0].Name).toBe("Aa*** Sh***");
    expect(rowRes.rows[0].Email).toBe("aa***@example.edu");
    expect(rowRes.rows[0].USN).toBe("1R***01");
    expect(String(rowRes.rows[0].Phone)).toMatch(/\*{4,}3210$/);

    // 2. Numeric filter & search
    const filtered = await queryTableExplorer(session, {
      table: dt,
      schemaCols: cols,
      filters: [{ column: "Score", op: "gte", value: "88" }],
    });
    expect(filtered.total_rows).toBe(2);

    // 3. Group-by allowed numeric sum
    const grouped = await queryTableExplorer(session, {
      table: dt,
      schemaCols: cols,
      groupBy: "College",
      aggColumn: "Score",
      aggFunc: "avg",
      maskPii: true,
    });
    expect(grouped.mode).toBe("grouped");
    expect(grouped.rows[0].College).toBe("RNSIT");
    expect(grouped.rows[0].avg_Score).toBe(90);

    // 4. Blocks min/max on masked/personal column while maskPii is true
    await expect(
      queryTableExplorer(session, {
        table: dt,
        schemaCols: cols,
        groupBy: "College",
        aggColumn: "Email",
        aggFunc: "min",
        maskPii: true,
      })
    ).rejects.toThrow(/Only 'count' aggregation is allowed/);

    await expect(
      queryTableExplorer(session, {
        table: dt,
        schemaCols: cols,
        groupBy: "College",
        aggColumn: "USN",
        aggFunc: "max",
        maskPii: true,
      })
    ).rejects.toThrow(/Only 'count' aggregation is allowed/);

    // 5. Allows count on protected column
    const countGrouped = await queryTableExplorer(session, {
      table: dt,
      schemaCols: cols,
      groupBy: "College",
      aggColumn: "Email",
      aggFunc: "count",
      maskPii: true,
    });
    expect(countGrouped.rows[0].row_count).toBe(2);
  });

  it("ingests Apache Parquet locally via hyparquet and queries it in DuckDB-WASM", async () => {
    const pqBytes = Uint8Array.from(Buffer.from(parityFixture.parquet_b64, "base64"));
    const { ingest } = await ingestUploadedBytes(pqBytes, "sample_events.parquet");
    session.registerTables(ingest.tables);

    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const exp = await queryTableExplorer(session, {
      table: ingest.tables.sample_events,
      schemaCols: schema.tables.sample_events,
      sortBy: "fee",
      sortDir: "desc",
    });

    expect(ingest.metas[0].row_count).toBe(2);
    expect(ingest.tables.sample_events.columns).toEqual(["id", "event", "fee"]);
    expect(exp.rows[0].event).toBe("AI Track");
    expect(exp.rows[0].fee).toBe(450.5);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { computeEventInsights } from "../engine/analyticsEvents";
import { computeOverviewMetrics } from "../engine/analyticsOverview";
import { buildStorySummary } from "../engine/analyticsStory";
import {
  applyCityReviewDecision,
  normalizeCityName,
  resolveCities,
} from "../engine/cityResolver";
import { DEFAULT_CITY_ALIASES_YAML } from "../engine/defaultCityAliases";
import { DuckDBSession } from "../engine/duckdbEngine";
import { queryTableExplorer } from "../engine/explorer";
import { ingestUploadedBytes } from "../engine/ingestion";
import { generatePdfReportBytes } from "../engine/pdfReport";
import { inferSchemaAndRelationships } from "../engine/schemaDetector";
import { createTestDuckDBSession } from "./duckdbTestHelper";

describe("City/place name resolver & end-to-end integration", () => {
  let duck: DuckDBSession;

  beforeAll(async () => {
    duck = await createTestDuckDBSession();
  });

  afterAll(() => {
    duck?.close();
  });

  it("normalizes case, punctuation, extra spaces, states, and PIN codes", () => {
    const n1 = normalizeCityName("Bangalore, Karnataka - 560001");
    const n2 = normalizeCityName("  bengaluru  (560 078) ");
    expect(n1.coreNorm).toBe("bangalore");
    expect(n2.coreNorm).toBe("bengaluru");
    expect(normalizeCityName("Mysore, KA 570001").coreNorm).toBe("mysore");
    expect(normalizeCityName("N/A").isInvalid).toBe(true);
    expect(normalizeCityName("560001").isInvalid).toBe(true);
  });

  it("merges Bangalore/Banglore/Bengaluru/Bengaluru Urban -> Bengaluru, Mysore -> Mysuru, Mangalore -> Mangaluru, keeping Bengaluru Rural separate", () => {
    const counts = new Map<string, number>([
      ["Bangalore", 4],
      ["Banglore", 2],
      ["Bengaluru", 3],
      ["Bengaluru Urban", 2],
      ["Bangalore, Karnataka 560001", 1],
      ["Bengaluru Rural", 3],
      ["Mysore", 2],
      ["Mysuru, KA", 1],
      ["Mangalore", 2],
      ["Mangaluru", 1],
    ]);

    const res = resolveCities(counts, DEFAULT_CITY_ALIASES_YAML);
    const byRaw = Object.fromEntries(res.items.map((i) => [i.original, i]));

    expect(byRaw["Bangalore"].canonical).toBe("Bengaluru");
    expect(byRaw["Banglore"].canonical).toBe("Bengaluru");
    expect(byRaw["Bengaluru"].canonical).toBe("Bengaluru");
    expect(byRaw["Bengaluru Urban"].canonical).toBe("Bengaluru");
    expect(byRaw["Bangalore, Karnataka 560001"].canonical).toBe("Bengaluru");

    // Distinct district/area must NEVER merge
    expect(byRaw["Bengaluru Rural"].canonical).toBe("Bengaluru Rural");
    expect(byRaw["Mysore"].canonical).toBe("Mysuru");
    expect(byRaw["Mysuru, KA"].canonical).toBe("Mysuru");
    expect(byRaw["Mangalore"].canonical).toBe("Mangaluru");
    expect(byRaw["Mangaluru"].canonical).toBe("Mangaluru");

    // Auto-merged count equals distinct valid raw minus final clean cities
    expect(res.summary.distinct_valid_raw).toBe(10);
    expect(res.summary.distinct_canonical).toBe(4);
    expect(res.summary.auto_merged_variants).toBe(6);
  });

  it("handles uncertain typos via 'Same city?' queue and supports undo", () => {
    const counts = new Map<string, number>([
      ["Bengaluru", 10],
      ["Udupi", 5],
      ["Udapii", 2], // Fuzzy medium -> asks "Same city?"
    ]);
    const res1 = resolveCities(counts, DEFAULT_CITY_ALIASES_YAML);
    const byRaw1 = Object.fromEntries(res1.items.map((i) => [i.original, i]));
    expect(byRaw1["Udapii"].reviewed).toBe(false);
    expect(byRaw1["Udapii"].suggested_canonical).toBe("Udupi");

    // Accept then Undo
    let yaml = applyCityReviewDecision(DEFAULT_CITY_ALIASES_YAML, "accept", "Udapii", "Udupi").yamlText;
    const res2 = resolveCities(counts, yaml);
    expect(res2.items.find((i) => i.original === "Udapii")?.canonical).toBe("Udupi");
    expect(res2.items.find((i) => i.original === "Udapii")?.reviewed).toBe(true);

    yaml = applyCityReviewDecision(yaml, "undo", "Udapii").yamlText;
    const res3 = resolveCities(counts, yaml);
    expect(res3.items.find((i) => i.original === "Udapii")?.reviewed).toBe(false);
  });

  it("uses clean city names in charts, DuckDB Explorer filters/grouping, and Story PDF while keeping original rows intact", async () => {
    const wb = XLSX.utils.book_new();
    const sheetRows = [
      ["Name", "Email", "City", "College", "Event", "Payment Status"],
      ["Aarav Sharma", "aarav@example.edu", "Bangalore", "RNSIT", "Hackathon", "Paid"],
      ["Diya Nair", "diya@example.edu", "Banglore", "RNSIT", "Hackathon", "Paid"],
      ["Rohan Verma", "rohan@example.edu", "Bengaluru Urban", "BMSCE", "Hackathon", "Paid"],
      ["Sneha Rao", "sneha@example.edu", "Bengaluru Rural", "BMSIT", "Workshop", "Unpaid"],
      ["Vikram K", "vikram@example.edu", "Mysore", "DSCE", "Workshop", "Paid"],
      ["Meera I", "meera@example.edu", "Mysuru, KA", "RVCE", "Workshop", "Paid"],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows), "Registrations");
    const bytes = new Uint8Array(
      XLSX.write(wb, { type: "array", bookType: "xlsx", compression: true }) as ArrayBuffer
    );

    const { ingest } = await ingestUploadedBytes(bytes, "cities_test.xlsx");
    duck.registerTables(ingest.tables);

    const schema = inferSchemaAndRelationships(ingest.tables, ingest.metas, []);
    const cityCol = schema.tables.Registrations.find((c) => c.column === "City")!;
    expect(cityCol.semantic_role).toBe("city");

    // Original raw rows remain unmodified in DataTable
    expect(ingest.tables.Registrations.rows[0].City).toBe("Bangalore");
    expect(ingest.tables.Registrations.rows[1].City).toBe("Banglore");

    const overview = computeOverviewMetrics(
      ingest.tables,
      ingest.metas,
      schema,
      undefined,
      false,
      DEFAULT_CITY_ALIASES_YAML
    );
    const events = computeEventInsights(
      ingest.tables,
      ingest.metas,
      schema,
      undefined,
      false,
      DEFAULT_CITY_ALIASES_YAML
    );
    const story = buildStorySummary(ingest.tables, ingest.metas, schema, overview, events);
    const cityRes = resolveCities(
      new Map([
        ["Bangalore", 1],
        ["Banglore", 1],
        ["Bengaluru Urban", 1],
        ["Bengaluru Rural", 1],
        ["Mysore", 1],
        ["Mysuru, KA", 1],
      ]),
      DEFAULT_CITY_ALIASES_YAML
    );

    // Event insights & overview use clean city names
    expect(events.city_split?.unique_cities).toBe(3); // Bengaluru, Mysuru, Bengaluru Rural
    expect(events.city_split?.top_cities[0]).toEqual({ city: "Bengaluru", count: 3, pct: 50 });

    // Explorer filter "City eq Bengaluru" matches all 3 merged variants
    const filtered = await queryTableExplorer(duck, {
      table: ingest.tables.Registrations,
      schemaCols: schema.tables.Registrations,
      filters: [{ column: "City", op: "eq", value: "Bengaluru" }],
      cleanValueMaps: { City: cityRes.raw_to_canonical },
    });
    expect(filtered.total_rows).toBe(3);
    expect(filtered.rows.every((r) => r.City === "Bengaluru")).toBe(true);

    // Explorer groupBy City groups into Bengaluru (3), Mysuru (2), Bengaluru Rural (1)
    const grouped = await queryTableExplorer(duck, {
      table: ingest.tables.Registrations,
      schemaCols: schema.tables.Registrations,
      groupBy: "City",
      cleanValueMaps: { City: cityRes.raw_to_canonical },
    });
    expect(grouped.rows[0]).toEqual({ City: "Bengaluru", row_count: 3 });
    expect(grouped.rows.some((r) => r.City === "Bengaluru Rural" && r.row_count === 1)).toBe(true);

    // PDF exports cleanly with clean cities
    const pdf = generatePdfReportBytes(
      "cities_test.xlsx",
      "Excel (.xlsx)",
      schema,
      overview,
      events,
      story
    );
    expect(new TextDecoder("latin1").decode(pdf.slice(0, 5))).toBe("%PDF-");
  });
});

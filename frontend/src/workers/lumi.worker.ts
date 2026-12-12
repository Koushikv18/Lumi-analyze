/**
 * Dedicated Web Worker running DuckDB-WASM, sql.js, SheetJS, PapaParse,
 * schema detection, overview/event analytics, org resolution, SQL explorer, and PDF export.
 * All file data stays strictly in Worker memory — zero network requests, zero server uploads.
 */

import {
  BROWSER_RUNTIME,
  createDuckDB,
  type DuckDBBundles,
  VoidLogger,
} from "@duckdb/browser-blocking";

import { computeEventInsights } from "../lib/engine/analyticsEvents";
import { computeOverviewMetrics } from "../lib/engine/analyticsOverview";
import { buildStorySummary } from "../lib/engine/analyticsStory";
import { extractCityData, resolveCities } from "../lib/engine/cityResolver";
import { buildSyntheticDemoXlsxBytes } from "../lib/engine/demoDataset";
import { DuckDBSession } from "../lib/engine/duckdbEngine";
import { queryTableExplorer } from "../lib/engine/explorer";
import { ingestUploadedBytes, loadCsvFromBytes } from "../lib/engine/ingestion";
import { extractCollegeAndUsnData, resolveOrganizations } from "../lib/engine/orgResolver";
import { generatePdfReportBytes } from "../lib/engine/pdfReport";
import {
  inferSchemaAndRelationships,
  type SchemaAdjustmentState,
  type SchemaOverrides,
} from "../lib/engine/schemaDetector";
import {
  detectFileTypeLabel,
  getExtension,
  validateExtension,
  validateFileSizeForDevice,
} from "../lib/engine/security";
import type { DataTable, DeclaredForeignKey } from "../lib/engine/types";
import type {
  AggFunc,
  CityResolverResponse,
  CsvParseOptions,
  CsvPreviewData,
  EventInsightsResponse,
  ExplorerFilter,
  ExplorerResponse,
  OrgResolverResponse,
  OverviewResponse,
  SchemaResponse,
  StoryResponse,
  UploadSession,
} from "../lib/types";

interface WorkerState {
  sessionId: string;
  filename: string;
  formatLabel: string;
  fileSizeBytes: number;
  tables: Record<string, DataTable>;
  metas: Array<DataTable["meta"]>;
  declaredFks: DeclaredForeignKey[];
  csvOptions: CsvParseOptions | null;
  csvPreview: CsvPreviewData | null;
  rawCsvBytes?: Uint8Array;
  schema: SchemaResponse | null;
  cityRawToCanonical: Record<string, string>;
}

let duckSession: DuckDBSession | null = null;
let duckInitPromise: Promise<DuckDBSession> | null = null;
let state: WorkerState | null = null;

function postWorkerMessage(msg: unknown, transfer?: Transferable[]): void {
  const scope = self as unknown as {
    postMessage: (message: unknown, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) scope.postMessage(msg, transfer);
  else scope.postMessage(msg);
}

function postProgress(id: string, stage: string, pct: number): void {
  postWorkerMessage({ kind: "lumi-progress", id, stage, pct });
}

async function getDuckSession(progress?: (stage: string, pct: number) => void): Promise<DuckDBSession> {
  if (duckSession) return duckSession;
  if (duckInitPromise) return duckInitPromise;

  duckInitPromise = (async () => {
    const origin = self.location.origin;
    const bundles: DuckDBBundles = {
      mvp: {
        mainModule: `${origin}/duckdb/duckdb-mvp.wasm`,
        mainWorker: `${origin}/duckdb/duckdb-browser-mvp.worker.js`,
      },
      eh: {
        mainModule: `${origin}/duckdb/duckdb-eh.wasm`,
        mainWorker: `${origin}/duckdb/duckdb-browser-eh.worker.js`,
      },
    };
    const db = await createDuckDB(bundles, new VoidLogger(), BROWSER_RUNTIME);
    await db.instantiate((p: { bytesLoaded: number; bytesTotal: number }) => {
      if (p.bytesTotal > 0 && progress) {
        const subPct = 15 + Math.round((p.bytesLoaded / p.bytesTotal) * 20);
        progress("Initializing local DuckDB-WASM engine", Math.min(35, subPct));
      }
    });
    db.open({});
    const conn = db.connect();
    try {
      conn.query("SET autoinstall_known_extensions=false;");
      conn.query("SET autoload_known_extensions=false;");
    } catch {
      // ignore if unsupported in this build
    }
    duckSession = new DuckDBSession(db as never, conn as never);
    return duckSession;
  })().catch((err) => {
    duckInitPromise = null;
    throw err;
  });

  return duckInitPromise;
}

function buildUploadSession(st: WorkerState): UploadSession {
  const totalRows = st.metas.reduce((acc, m) => acc + m.row_count, 0);
  return {
    session_id: st.sessionId,
    filename: st.filename,
    format: st.formatLabel,
    file_size_bytes: st.fileSizeBytes,
    table_count: st.metas.length,
    total_rows: totalRows,
    requires_csv_confirmation: Boolean(st.csvPreview),
    csv_preview: st.csvPreview,
    tables: st.metas.map((m) => ({
      name: m.name,
      sql_name: m.sql_name,
      row_count: m.row_count,
      column_count: m.column_count,
      columns: m.columns,
      blank_rows_removed: m.blank_rows_removed,
      header_row_index: m.header_row_index,
      banner_summary: m.banner_summary,
      object_type: m.object_type,
      primary_keys: m.primary_keys,
    })),
  };
}

function computeAllAnalytics(
  st: WorkerState,
  aliasesYaml: string,
  schemaOverrides: SchemaOverrides | SchemaAdjustmentState,
  includeRollups: boolean,
  cityAliasesYaml?: string
): {
  schema: SchemaResponse;
  overview: OverviewResponse;
  eventInsights: EventInsightsResponse;
  orgResolver: OrgResolverResponse;
  cityResolver: CityResolverResponse;
  story: StoryResponse;
} {
  const schema = inferSchemaAndRelationships(
    st.tables,
    st.metas,
    st.declaredFks,
    schemaOverrides
  );
  st.schema = schema;

  const overview = computeOverviewMetrics(
    st.tables,
    st.metas,
    schema,
    aliasesYaml,
    includeRollups,
    cityAliasesYaml
  );
  const eventInsights = computeEventInsights(
    st.tables,
    st.metas,
    schema,
    aliasesYaml,
    includeRollups,
    cityAliasesYaml
  );

  const activeNames = includeRollups
    ? st.metas.map((m) => m.name)
    : st.metas
        .filter((m) => !(schema.rollup_tables ?? []).some((r) => r.exclude_from_totals && r.table === m.name))
        .map((m) => m.name);

  const { counts, usnsByVal } = extractCollegeAndUsnData(st.tables, schema, activeNames);
  let orgResolver: OrgResolverResponse;
  if (counts.size === 0) {
    orgResolver = {
      has_org_column: false,
      items: [],
      summary: {
        distinct_raw: 0,
        distinct_canonical: 0,
        auto_merged_variants: 0,
        unreviewed_count: 0,
        learned_usn_codes: {},
      },
      canonical_counts: [],
    };
  } else {
    orgResolver = {
      has_org_column: true,
      ...resolveOrganizations(counts, usnsByVal, aliasesYaml),
    };
  }

  const cityCounts = extractCityData(st.tables, schema, activeNames);
  let cityResolver: CityResolverResponse;
  if (cityCounts.size === 0) {
    cityResolver = {
      has_city_column: false,
      items: [],
      summary: {
        distinct_raw: 0,
        distinct_valid_raw: 0,
        distinct_canonical: 0,
        auto_merged_variants: 0,
        unreviewed_count: 0,
      },
      canonical_counts: [],
      raw_to_canonical: {},
    };
    st.cityRawToCanonical = {};
  } else {
    const resolved = resolveCities(cityCounts, cityAliasesYaml);
    cityResolver = {
      has_city_column: true,
      ...resolved,
    };
    st.cityRawToCanonical = resolved.raw_to_canonical;
  }

  const story = buildStorySummary(
    st.tables,
    st.metas,
    schema,
    overview,
    eventInsights,
    includeRollups
  );

  return { schema, overview, eventInsights, orgResolver, cityResolver, story };
}

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/out of memory|allocation|oom|rangeerror|array buffer allocation failed/i.test(msg)) {
    return "File is too large for this device's browser memory. Try closing unused tabs or filtering rows before uploading.";
  }
  return msg;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  if (!msg || msg.kind !== "lumi-req") return;

  const { id, action, payload } = msg;

  try {
    if (action === "loadDemo" || action === "ingestFile") {
      const demo = action === "loadDemo" ? buildSyntheticDemoXlsxBytes() : null;
      const filename = demo ? demo.filename : (payload as { filename: string }).filename;
      const bytes = demo
        ? demo.bytes
        : new Uint8Array((payload as { buffer: ArrayBuffer }).buffer);
      const { csvOptions, aliasesYaml, cityAliasesYaml, schemaOverrides, includeRollups } = payload as {
        csvOptions?: CsvParseOptions | null;
        aliasesYaml: string;
        cityAliasesYaml?: string;
        schemaOverrides: SchemaOverrides;
        includeRollups: boolean;
      };
      validateExtension(filename);
      validateFileSizeForDevice(bytes.byteLength);

      postProgress(id, "Starting local DuckDB-WASM engine", 12);
      const duck = await getDuckSession((stage, pct) => postProgress(id, stage, pct));

      // Clear any prior DuckDB tables from previous upload
      if (state) {
        for (const m of state.metas) {
          try {
            await duck.execute(`DROP TABLE IF EXISTS "${m.sql_name.replace(/"/g, '""')}"`);
          } catch {
            // ignore
          }
        }
      }

      const sessionId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `local-${Date.now()}`;

      const { ingest, csvPreview } = await ingestUploadedBytes(
        bytes,
        filename,
        csvOptions,
        (stage, pct) => postProgress(id, stage, pct)
      );
      postProgress(id, "Registering tables in DuckDB-WASM", 60);
      duck.registerTables(ingest.tables, (stage, pct) => postProgress(id, stage, pct));
      state = {
        sessionId,
        filename,
        formatLabel: ingest.formatLabel,
        fileSizeBytes: ingest.fileSizeBytes,
        tables: ingest.tables,
        metas: ingest.metas,
        declaredFks: ingest.declaredFks,
        csvOptions: ingest.csvOptions,
        csvPreview,
        rawCsvBytes: ingest.rawCsvBytes,
        schema: null,
        cityRawToCanonical: {},
      };

      postProgress(id, "Detecting schema & computing analytics", 82);
      const analytics = computeAllAnalytics(
        state,
        aliasesYaml,
        schemaOverrides,
        includeRollups,
        cityAliasesYaml
      );
      postProgress(id, "Ready", 100);

      self.postMessage({
        kind: "lumi-res",
        id,
        ok: true,
        result: {
          session: buildUploadSession(state),
          ...analytics,
        },
      });
      return;
    }

    if (action === "reparseCsv") {
      if (!state || !state.rawCsvBytes) {
        throw new Error("CSV source buffer is not available for re-parsing.");
      }
      const { options, aliasesYaml, cityAliasesYaml, schemaOverrides, includeRollups } = payload as {
        options: CsvParseOptions;
        aliasesYaml: string;
        cityAliasesYaml?: string;
        schemaOverrides: SchemaOverrides;
        includeRollups: boolean;
      };
      postProgress(id, "Re-parsing CSV dialect", 35);
      const duck = await getDuckSession();
      for (const m of state.metas) {
        try {
          await duck.execute(`DROP TABLE IF EXISTS "${m.sql_name.replace(/"/g, '""')}"`);
        } catch {
          // ignore
        }
      }

      const { tables, metas, usedOptions, preview } = loadCsvFromBytes(
        state.rawCsvBytes,
        state.filename,
        options
      );
      duck.registerTables(tables, (stage, pct) => postProgress(id, stage, pct));

      state.tables = tables;
      state.metas = metas;
      state.csvOptions = usedOptions;
      state.csvPreview = preview;
      state.formatLabel = detectFileTypeLabel(getExtension(state.filename)).label;

      const analytics = computeAllAnalytics(
        state,
        aliasesYaml,
        schemaOverrides,
        includeRollups,
        cityAliasesYaml
      );
      postProgress(id, "Ready", 100);
      self.postMessage({
        kind: "lumi-res",
        id,
        ok: true,
        result: {
          session: buildUploadSession(state),
          ...analytics,
        },
      });
      return;
    }

    if (action === "confirmCsv") {
      if (state) {
        state.csvPreview = null;
      }
      self.postMessage({ kind: "lumi-res", id, ok: true, result: state ? buildUploadSession(state) : null });
      return;
    }

    if (action === "recompute") {
      if (!state) throw new Error("No active dataset loaded.");
      const { aliasesYaml, cityAliasesYaml, schemaOverrides, includeRollups } = payload as {
        aliasesYaml: string;
        cityAliasesYaml?: string;
        schemaOverrides: SchemaOverrides;
        includeRollups: boolean;
      };
      const analytics = computeAllAnalytics(
        state,
        aliasesYaml,
        schemaOverrides,
        includeRollups,
        cityAliasesYaml
      );
      self.postMessage({ kind: "lumi-res", id, ok: true, result: analytics });
      return;
    }

    if (action === "exploreTable") {
      if (!state || !state.schema) throw new Error("No active dataset loaded.");
      const duck = await getDuckSession();
      const { table, search, filters, sortBy, sortDir, groupBy, aggColumn, aggFunc, page, pageSize, maskPii } =
        payload as {
          table: string;
          search?: string | null;
          filters?: ExplorerFilter[];
          sortBy?: string | null;
          sortDir?: "asc" | "desc";
          groupBy?: string | null;
          aggColumn?: string | null;
          aggFunc?: AggFunc;
          page?: number;
          pageSize?: number;
          maskPii?: boolean;
        };
      const dt = state.tables[table];
      if (!dt) throw new Error(`Unknown table '${table}'.`);
      const schemaCols = state.schema.tables[table] ?? [];
      const cleanValueMaps: Record<string, Record<string, string>> = {};
      if (Object.keys(state.cityRawToCanonical).length > 0) {
        for (const col of schemaCols) {
          if (col.semantic_role === "city") {
            cleanValueMaps[col.column] = state.cityRawToCanonical;
          }
        }
      }
      const res: ExplorerResponse = await queryTableExplorer(duck, {
        table: dt,
        schemaCols,
        search,
        filters,
        sortBy,
        sortDir,
        groupBy,
        aggColumn,
        aggFunc,
        page,
        pageSize,
        maskPii,
        cleanValueMaps,
      });
      self.postMessage({ kind: "lumi-res", id, ok: true, result: res });
      return;
    }

    if (action === "exportPdf") {
      if (!state) throw new Error("No active dataset loaded.");
      const { aliasesYaml, cityAliasesYaml, schemaOverrides, includeRollups } = payload as {
        aliasesYaml: string;
        cityAliasesYaml?: string;
        schemaOverrides: SchemaOverrides;
        includeRollups: boolean;
      };
      const { schema, overview, eventInsights, story } = computeAllAnalytics(
        state,
        aliasesYaml,
        schemaOverrides,
        includeRollups,
        cityAliasesYaml
      );
      const pdfBytes = generatePdfReportBytes(
        state.filename,
        state.formatLabel,
        schema,
        overview,
        eventInsights,
        story
      );
      postWorkerMessage(
        { kind: "lumi-res", id, ok: true, result: pdfBytes },
        [pdfBytes.buffer as ArrayBuffer]
      );
      return;
    }

    if (action === "clearSession") {
      if (state && duckSession) {
        for (const m of state.metas) {
          try {
            await duckSession.execute(`DROP TABLE IF EXISTS "${m.sql_name.replace(/"/g, '""')}"`);
          } catch {
            // ignore
          }
        }
      }
      state = null;
      self.postMessage({ kind: "lumi-res", id, ok: true, result: true });
      return;
    }

    throw new Error(`Unknown worker action: ${String(action)}`);
  } catch (err) {
    self.postMessage({
      kind: "lumi-res",
      id,
      ok: false,
      error: friendlyError(err),
    });
  }
};

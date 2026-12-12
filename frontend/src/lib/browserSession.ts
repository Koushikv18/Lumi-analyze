/**
 * Browser-only session client managing the DuckDB-WASM Web Worker and local preferences.
 * Zero backend HTTP calls; uploaded files stay strictly in worker memory.
 */

import { applyCityReviewDecision } from "./engine/cityResolver";
import { applyReviewDecision } from "./engine/orgResolver";
import type { SchemaAdjustmentState } from "./engine/schemaDetector";
import { validateExtension, validateFileSizeForDevice } from "./engine/security";
import {
  clearStoredSchemaAdjustments,
  computeSchemaFingerprint,
  loadStoredAliasesYaml,
  loadStoredCityAliasesYaml,
  loadStoredSchemaAdjustments,
  saveAddedRelationship,
  saveIgnoredRelationship,
  saveStoredAliasesYaml,
  saveStoredCityAliasesYaml,
  saveStoredColumnMask,
  saveStoredColumnType,
  saveStoredRollupExclude,
} from "./storage";
import type {
  AggFunc,
  CityResolverResponse,
  ColumnClass,
  CsvParseOptions,
  EventInsightsResponse,
  ExplorerFilter,
  ExplorerResponse,
  InferredRelationship,
  OrgResolverResponse,
  OverviewResponse,
  SchemaResponse,
  StoryResponse,
  UploadSession,
} from "./types";

export interface FullAnalysisBundle {
  session: UploadSession;
  schema: SchemaResponse;
  overview: OverviewResponse;
  eventInsights: EventInsightsResponse;
  orgResolver: OrgResolverResponse;
  cityResolver: CityResolverResponse;
  story: StoryResponse;
}

export interface ProgressUpdate {
  stage: string;
  pct: number;
}

type PendingRequest = {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (p: ProgressUpdate) => void;
};

let workerInstance: Worker | null = null;
let reqCounter = 0;
const pending = new Map<string, PendingRequest>();

function ensureWorker(): Worker {
  if (typeof window === "undefined") {
    throw new Error("DuckDB Web Worker can only run in the browser.");
  }
  if (!workerInstance) {
    workerInstance = new Worker(new URL("../workers/lumi.worker.ts", import.meta.url), {
      type: "module",
    });
    workerInstance.onmessage = (ev: MessageEvent) => {
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.kind === "lumi-progress") {
        const item = pending.get(msg.id);
        item?.onProgress?.({ stage: msg.stage, pct: msg.pct });
        return;
      }
      if (msg.kind === "lumi-res") {
        const item = pending.get(msg.id);
        if (!item) return;
        pending.delete(msg.id);
        if (msg.ok) item.resolve(msg.result);
        else item.reject(new Error(msg.error || "Worker execution failed."));
      }
    };
    workerInstance.onerror = (ev) => {
      const err = new Error(ev.message || "Web Worker encountered an unexpected error.");
      for (const [id, item] of pending.entries()) {
        item.reject(err);
        pending.delete(id);
      }
    };
  }
  return workerInstance;
}

function callWorker<T>(
  action: string,
  payload: unknown,
  options?: { transfer?: Transferable[]; onProgress?: (p: ProgressUpdate) => void }
): Promise<T> {
  const w = ensureWorker();
  const id = `req_${++reqCounter}_${Date.now()}`;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
      onProgress: options?.onProgress,
    });
    w.postMessage({ kind: "lumi-req", id, action, payload }, options?.transfer ?? []);
  });
}

async function applySavedAdjustments(
  initial: FullAnalysisBundle,
  includeRollups: boolean
): Promise<FullAnalysisBundle & { schemaFingerprint: string }> {
  const fingerprint = computeSchemaFingerprint(initial.session.filename, initial.schema.tables);
  const adj = loadStoredSchemaAdjustments(fingerprint);
  if (Object.keys(adj).length > 0) {
    const recomputed = await callWorker<Omit<FullAnalysisBundle, "session">>("recompute", {
      aliasesYaml: loadStoredAliasesYaml(),
      cityAliasesYaml: loadStoredCityAliasesYaml(),
      schemaOverrides: adj,
      includeRollups,
    });
    return { session: initial.session, ...recomputed, schemaFingerprint: fingerprint };
  }
  return { ...initial, schemaFingerprint: fingerprint };
}

export async function analyzeUploadedFile(
  file: File,
  onProgress?: (p: ProgressUpdate) => void,
  includeRollups = false
): Promise<FullAnalysisBundle & { schemaFingerprint: string }> {
  onProgress?.({ stage: "Checking file size & type", pct: 4 });
  validateExtension(file.name);
  validateFileSizeForDevice(file.size);

  const buffer = await file.arrayBuffer();
  const aliasesYaml = loadStoredAliasesYaml();
  const cityAliasesYaml = loadStoredCityAliasesYaml();

  const initial = await callWorker<FullAnalysisBundle>(
    "ingestFile",
    {
      filename: file.name,
      buffer,
      aliasesYaml,
      cityAliasesYaml,
      schemaOverrides: {},
      includeRollups,
    },
    { transfer: [buffer], onProgress }
  );
  return applySavedAdjustments(initial, includeRollups);
}

export async function analyzeDemoDataset(
  onProgress?: (p: ProgressUpdate) => void,
  includeRollups = false
): Promise<FullAnalysisBundle & { schemaFingerprint: string }> {
  onProgress?.({ stage: "Generating synthetic demo dataset", pct: 5 });
  const aliasesYaml = loadStoredAliasesYaml();
  const cityAliasesYaml = loadStoredCityAliasesYaml();

  const initial = await callWorker<FullAnalysisBundle>(
    "loadDemo",
    {
      aliasesYaml,
      cityAliasesYaml,
      schemaOverrides: {},
      includeRollups,
    },
    { onProgress }
  );
  return applySavedAdjustments(initial, includeRollups);
}

export async function reparseCsvOptions(
  options: CsvParseOptions,
  schemaFingerprint: string,
  includeRollups = false
): Promise<FullAnalysisBundle> {
  const aliasesYaml = loadStoredAliasesYaml();
  const cityAliasesYaml = loadStoredCityAliasesYaml();
  const adj = loadStoredSchemaAdjustments(schemaFingerprint);
  return callWorker<FullAnalysisBundle>("reparseCsv", {
    options,
    aliasesYaml,
    cityAliasesYaml,
    schemaOverrides: adj,
    includeRollups,
  });
}

export async function confirmCsvOptions(): Promise<UploadSession | null> {
  return callWorker<UploadSession | null>("confirmCsv", {});
}

export async function recomputeAnalytics(
  schemaFingerprint: string,
  includeRollups = false,
  overrideAdj?: SchemaAdjustmentState
): Promise<Omit<FullAnalysisBundle, "session">> {
  return callWorker<Omit<FullAnalysisBundle, "session">>("recompute", {
    aliasesYaml: loadStoredAliasesYaml(),
    cityAliasesYaml: loadStoredCityAliasesYaml(),
    schemaOverrides: overrideAdj ?? loadStoredSchemaAdjustments(schemaFingerprint),
    includeRollups,
  });
}

export async function overrideSchemaColumn(
  schemaFingerprint: string,
  table: string,
  column: string,
  type: ColumnClass,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const adj = saveStoredColumnType(schemaFingerprint, table, column, type);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function toggleSchemaColumnMask(
  schemaFingerprint: string,
  table: string,
  column: string,
  mask: boolean,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const adj = saveStoredColumnMask(schemaFingerprint, table, column, mask);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function toggleRollupExclusion(
  schemaFingerprint: string,
  table: string,
  exclude: boolean,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const adj = saveStoredRollupExclude(schemaFingerprint, table, exclude);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function addUserRelationship(
  schemaFingerprint: string,
  rel: {
    from_table: string;
    from_column: string;
    to_table: string;
    to_column: string;
    type: "foreign_key" | "shared_entity";
  },
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const created: InferredRelationship = {
    id: `user_${rel.from_table}_${rel.from_column}_${rel.to_table}_${rel.to_column}_${Date.now()}`,
    type: rel.type,
    source: "inferred",
    from_table: rel.from_table,
    from_column: rel.from_column,
    to_table: rel.to_table,
    to_column: rel.to_column,
    overlap_count: 0,
    confidence: 1.0,
    description: `User-defined: ${rel.from_table}.${rel.from_column} -> ${rel.to_table}.${rel.to_column}`,
    user_defined: true,
  };
  const adj = saveAddedRelationship(schemaFingerprint, created);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function ignoreSchemaRelationship(
  schemaFingerprint: string,
  relId: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const adj = saveIgnoredRelationship(schemaFingerprint, relId);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function resetSchemaOverrides(
  schemaFingerprint: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const adj = clearStoredSchemaAdjustments(schemaFingerprint);
  return recomputeAnalytics(schemaFingerprint, includeRollups, adj);
}

export async function submitOrgReviewDecision(
  schemaFingerprint: string,
  action: "accept" | "reject" | "rename" | "split" | "undo" | "reset",
  original?: string,
  canonical?: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const currentYaml = loadStoredAliasesYaml();
  const { yamlText } = applyReviewDecision(currentYaml, action, original, canonical);
  saveStoredAliasesYaml(yamlText);
  return recomputeAnalytics(schemaFingerprint, includeRollups);
}

export async function updateAliasesYamlText(
  schemaFingerprint: string,
  yamlText: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  saveStoredAliasesYaml(yamlText);
  return recomputeAnalytics(schemaFingerprint, includeRollups);
}

export async function submitCityReviewDecision(
  schemaFingerprint: string,
  action: "accept" | "reject" | "rename" | "split" | "undo" | "reset",
  original?: string,
  canonical?: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  const currentYaml = loadStoredCityAliasesYaml();
  const { yamlText } = applyCityReviewDecision(currentYaml, action, original, canonical);
  saveStoredCityAliasesYaml(yamlText);
  return recomputeAnalytics(schemaFingerprint, includeRollups);
}

export async function updateCityAliasesYamlText(
  schemaFingerprint: string,
  yamlText: string,
  includeRollups = false
): Promise<Omit<FullAnalysisBundle, "session">> {
  saveStoredCityAliasesYaml(yamlText);
  return recomputeAnalytics(schemaFingerprint, includeRollups);
}

export async function queryExplorer(params: {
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
}): Promise<ExplorerResponse> {
  return callWorker<ExplorerResponse>("exploreTable", params);
}

export async function exportReportPdf(
  schemaFingerprint: string,
  includeRollups = false
): Promise<Blob> {
  const bytes = await callWorker<Uint8Array>("exportPdf", {
    aliasesYaml: loadStoredAliasesYaml(),
    cityAliasesYaml: loadStoredCityAliasesYaml(),
    schemaOverrides: loadStoredSchemaAdjustments(schemaFingerprint),
    includeRollups,
  });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: "application/pdf" });
}

export async function clearBrowserSession(): Promise<void> {
  if (!workerInstance) return;
  try {
    await callWorker("clearSession", {});
  } catch {
    // ignore cleanup error
  }
}

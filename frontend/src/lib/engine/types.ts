import type { CsvParseOptions, TableSummary } from "../types";

export type CellValue = string | number | boolean | null;

export interface DataTable {
  name: string;
  sqlName: string;
  columns: string[];
  rows: Array<Record<string, CellValue>>;
  meta: TableSummary & { dayfirst: boolean };
}

export interface DeclaredForeignKey {
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
}

export interface IngestResult {
  tables: Record<string, DataTable>;
  metas: Array<TableSummary & { dayfirst: boolean }>;
  declaredFks: DeclaredForeignKey[];
  csvOptions: CsvParseOptions | null;
  rawCsvBytes?: Uint8Array;
  formatLabel: string;
  fileSizeBytes: number;
}

export interface SqlResultRow {
  [col: string]: CellValue;
}

/**
 * Minimal async/sync SQL runner interface implemented by both
 * DuckDB-WASM (browser worker / Node) and in-memory fallback if needed.
 */
export interface SqlRunner {
  query(sql: string, params?: Array<string | number | boolean | null>): Promise<SqlResultRow[]>;
  execute(sql: string, params?: Array<string | number | boolean | null>): Promise<void>;
}

export type ProgressCallback = (stage: string, pct: number) => void;

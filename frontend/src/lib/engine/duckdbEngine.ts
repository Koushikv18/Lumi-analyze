/**
 * DuckDB-WASM session wrapper compatible with Browser Web Worker (`duckdb-browser-blocking`)
 * and Node/Vitest (`duckdb-node-blocking`). Zero CDN calls: loads static assets from `/duckdb/`.
 */

import type { DuckDBBindings, DuckDBConnection } from "@duckdb/duckdb-wasm/blocking";
import * as arrow from "apache-arrow";

import { detectFileTypeLabel, quoteIdentifier, validateExtension, validateFileSizeForDevice, validateMagicBytes } from "./security";
import type { CellValue, DataTable, ProgressCallback, SqlResultRow, SqlRunner } from "./types";
import { cleanCellValue, makeUniqueHeaders, sanitizeSqlIdentifier } from "./utils";

function arrowCellToJs(val: unknown): CellValue {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "boolean") return val;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  if (val instanceof Uint8Array) return `[${val.length} bytes]`;
  return String(val);
}

export function arrowTableToRows(table: arrow.Table): SqlResultRow[] {
  const fields = table.schema.fields.map((f) => f.name);
  const cols = fields.map((name) => table.getChild(name));
  const out: SqlResultRow[] = new Array(table.numRows);
  for (let r = 0; r < table.numRows; r++) {
    const rec: SqlResultRow = {};
    for (let c = 0; c < fields.length; c++) {
      rec[fields[c]] = arrowCellToJs(cols[c]?.get(r));
    }
    out[r] = rec;
  }
  return out;
}

export class DuckDBSession implements SqlRunner {
  constructor(
    public readonly bindings: DuckDBBindings,
    public readonly conn: DuckDBConnection
  ) {}

  async query(sql: string, params: Array<string | number | boolean | null> = []): Promise<SqlResultRow[]> {
    if (!params || params.length === 0) {
      const tbl = this.conn.query(sql);
      return arrowTableToRows(tbl);
    }
    const stmt = this.conn.prepare(sql);
    try {
      const tbl = stmt.query(...params);
      return arrowTableToRows(tbl);
    } finally {
      stmt.close();
    }
  }

  async execute(sql: string, params: Array<string | number | boolean | null> = []): Promise<void> {
    await this.query(sql, params);
  }

  /**
   * Register all tables from an ingested DataTable map into DuckDB-WASM.
   */
  registerTables(tables: Record<string, DataTable>, onProgress?: ProgressCallback): void {
    const entries = Object.values(tables);
    entries.forEach((dt, idx) => {
      if (dt.columns.length === 0) return;

      const pct = 55 + Math.round(((idx + 1) / Math.max(1, entries.length)) * 15);
      onProgress?.(`Loading '${dt.name}' into DuckDB`, pct);

      const qTable = quoteIdentifier(dt.sqlName);
      // Infer column storage type
      const colTypes = dt.columns.map((col) => {
        let sawNumber = false;
        let sawBool = false;
        let sawOther = false;
        for (const r of dt.rows) {
          const v = r[col];
          if (v === null || v === undefined) continue;
          if (typeof v === "number") sawNumber = true;
          else if (typeof v === "boolean") sawBool = true;
          else sawOther = true;
          if (sawOther || (sawNumber && sawBool)) return "VARCHAR";
        }
        if (sawNumber && !sawOther && !sawBool) return "DOUBLE";
        if (sawBool && !sawOther && !sawNumber) return "BOOLEAN";
        return "VARCHAR";
      });

      const colDefs = dt.columns
        .map((c, i) => `${quoteIdentifier(c)} ${colTypes[i]}`)
        .join(", ");

      this.conn.query(`DROP TABLE IF EXISTS ${qTable}`);
      this.conn.query(`CREATE TABLE ${qTable} (${colDefs})`);

      if (dt.rows.length > 0) {
        const placeholders = dt.columns.map(() => "?").join(", ");
        this.conn.query("BEGIN TRANSACTION");
        const stmt = this.conn.prepare(`INSERT INTO ${qTable} VALUES (${placeholders})`);
        try {
          for (const row of dt.rows) {
            const vals = dt.columns.map((col, i) => {
              const v = row[col];
              if (v === null || v === undefined) return null;
              if (colTypes[i] === "VARCHAR") return String(v);
              return v;
            });
            stmt.query(...vals);
          }
          stmt.close();
          this.conn.query("COMMIT");
        } catch (err) {
          try {
            stmt.close();
          } catch {
            // ignore close error on rollback
          }
          this.conn.query("ROLLBACK");
          throw err;
        }
      }
    });
  }

  /**
   * Ingest a Parquet file buffer directly inside DuckDB-WASM using `read_parquet`.
   */
  ingestParquetBytes(
    bytes: Uint8Array,
    filename: string,
    maxInMemoryRows = 100_000
  ): {
    tables: Record<string, DataTable>;
    metas: Array<DataTable["meta"]>;
    formatLabel: string;
    fileSizeBytes: number;
  } {
    const ext = validateExtension(filename);
    if (ext !== ".parquet") {
      throw new Error(`Expected .parquet file, got ${ext}`);
    }
    validateFileSizeForDevice(bytes.byteLength);
    validateMagicBytes(bytes, ext);

    const stem = filename.replace(/\.[^.]+$/, "") || "dataset";
    const usedSqlNames = new Set<string>();
    const sqlName = sanitizeSqlIdentifier(stem, 0, usedSqlNames);
    const qTable = quoteIdentifier(sqlName);
    const virtualFile = `upload_${Date.now()}.parquet`;

    this.bindings.registerFileBuffer(virtualFile, bytes);
    try {
      this.conn.query(`DROP TABLE IF EXISTS ${qTable}`);
      this.conn.query(`CREATE TABLE ${qTable} AS SELECT * FROM read_parquet('${virtualFile}')`);
    } catch (err) {
      throw new Error(`Invalid or corrupted Parquet file: ${(err as Error).message}`);
    } finally {
      try {
        this.bindings.dropFile(virtualFile);
      } catch {
        // ignore cleanup error
      }
    }

    const countTbl = this.conn.query(`SELECT COUNT(*) AS cnt FROM ${qTable}`);
    const totalRows = Number(arrowTableToRows(countTbl)[0]?.cnt ?? 0);
    if (totalRows === 0) {
      throw new Error("Parquet file contains 0 rows.");
    }

    const descTbl = this.conn.query(`DESCRIBE ${qTable}`);
    const descRows = arrowTableToRows(descTbl);
    const rawCols = descRows.map((r) => String(r.column_name));
    const uniqueCols = makeUniqueHeaders(rawCols);
    if (rawCols.some((c, i) => c !== uniqueCols[i])) {
      const selectAlias = rawCols
        .map((c, i) => `${quoteIdentifier(c)} AS ${quoteIdentifier(uniqueCols[i])}`)
        .join(", ");
      const tmpName = quoteIdentifier(`${sqlName}_renamed_tmp`);
      this.conn.query(`CREATE TABLE ${tmpName} AS SELECT ${selectAlias} FROM ${qTable}`);
      this.conn.query(`DROP TABLE ${qTable}`);
      this.conn.query(`ALTER TABLE ${tmpName} RENAME TO ${qTable}`);
    }

    const sampleTbl = this.conn.query(`SELECT * FROM ${qTable} LIMIT ${maxInMemoryRows}`);
    const sampleRowsRaw = arrowTableToRows(sampleTbl);
    const rows = sampleRowsRaw.map((rec) => {
      const cleanRec: Record<string, CellValue> = {};
      uniqueCols.forEach((col) => {
        cleanRec[col] = cleanCellValue(rec[col]);
      });
      return cleanRec;
    });

    const meta: DataTable["meta"] = {
      name: stem,
      sql_name: sqlName,
      row_count: totalRows,
      column_count: uniqueCols.length,
      columns: uniqueCols,
      blank_rows_removed: 0,
      header_row_index: null,
      banner_summary:
        totalRows > maxInMemoryRows
          ? [`Profiling sampled ${maxInMemoryRows.toLocaleString()} of ${totalRows.toLocaleString()} Parquet rows; Explorer queries full dataset.`]
          : [],
      object_type: "table",
      primary_keys: [],
      dayfirst: false,
    };

    return {
      tables: {
        [stem]: {
          name: stem,
          sqlName,
          columns: uniqueCols,
          rows,
          meta,
        },
      },
      metas: [meta],
      formatLabel: detectFileTypeLabel(ext).label,
      fileSizeBytes: bytes.byteLength,
    };
  }

  close(): void {
    try {
      this.conn.close();
    } catch {
      // ignore
    }
    try {
      this.bindings.reset();
    } catch {
      // ignore
    }
  }
}

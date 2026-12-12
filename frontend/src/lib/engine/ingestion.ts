/**
 * File ingestion for CSV (with dialect detection & preview), XLSX, JSON/JSONL,
 * SQLite (via sql.js reading tables, views, PKs, FKs), and Parquet (via DuckDB-WASM).
 */

import { parquetMetadata, parquetReadObjects } from "hyparquet";
import Papa from "papaparse";
import * as XLSX from "xlsx";

import type { CsvParseOptions, CsvPreviewData } from "../types";
import {
  detectFileTypeLabel,
  quoteIdentifier,
  validateExtension,
  validateFileSizeForDevice,
  validateMagicBytes,
} from "./security";
import type { CellValue, DataTable, DeclaredForeignKey, IngestResult, ProgressCallback } from "./types";
import { cleanCellValue, isEmptyCell, makeUniqueHeaders, sanitizeSqlIdentifier } from "./utils";

const STATUS_NOISE_VALUES = new Set([
  "done",
  "paid",
  "unpaid",
  "yes",
  "no",
  "y",
  "n",
  "true",
  "false",
  "pending",
  "completed",
  "complete",
  "cancelled",
  "canceled",
  "attended",
  "present",
  "absent",
  "verified",
  "confirmed",
  "ok",
  "na",
  "n/a",
  "none",
  "null",
  "-",
  "submitted",
  "approved",
  "rejected",
]);

const MEASURE_HEADER_TOKENS = new Set([
  "amount",
  "fee",
  "fees",
  "price",
  "cost",
  "revenue",
  "total",
  "subtotal",
  "discount",
  "tax",
  "salary",
  "score",
  "marks",
  "grade",
  "gpa",
  "cgpa",
  "age",
  "weight",
  "height",
  "qty",
  "quantity",
  "count",
  "pct",
  "percent",
  "percentage",
  "rate",
  "balance",
  "duration",
]);

const STRING_CODE_COL_HINTS = [
  "phone",
  "mobile",
  "contact",
  "whatsapp",
  "tel",
  "usn",
  "student_id",
  "student id",
  "roll",
  "reg_id",
  "reg id",
  "registration_id",
  "registration id",
  "reg no",
  "team_id",
  "team id",
  "team no",
  "group_id",
  "group id",
  "ticket",
  "booking",
  "isbn",
  "ean",
  "upc",
  "zip",
  "postal",
  "pin",
  "pincode",
  "code",
];

function isTeamIdHeader(header: string): boolean {
  const low = header.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!low) return false;
  if (
    [
      "team id",
      "team no",
      "team number",
      "team code",
      "group id",
      "group no",
      "reg id",
      "reg no",
      "registration id",
      "registration no",
      "ticket id",
      "booking id",
      "sl no",
      "sr no",
    ].some((pat) => low === pat || low.startsWith(pat + " ") || low.endsWith(" " + pat))
  ) {
    return true;
  }
  return low.includes("team") && (low.includes("id") || low.includes("no") || low.includes("code"));
}

function isMeasureHeader(header: string): boolean {
  const tokens = header.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return tokens.some((t) => MEASURE_HEADER_TOKENS.has(t));
}

function hasStringCodeHint(header: string): boolean {
  const low = header.toLowerCase().replace(/[_-]+/g, " ");
  return STRING_CODE_COL_HINTS.some((h) => low.includes(h));
}

/**
 * Forward-fill team/registration ID columns within contiguous blocks,
 * stopping cleanly at completely blank rows BEFORE blank rows are removed.
 */
export function forwardFillTeamIds(
  rows: Array<Record<string, unknown>>,
  columns: string[]
): Array<Record<string, unknown>> {
  const fillCols = columns.filter(isTeamIdHeader);
  if (fillCols.length === 0 || rows.length === 0) {
    return rows;
  }

  const out = rows.map((r) => ({ ...r }));
  const lastSeen: Record<string, unknown> = {};
  for (const col of fillCols) lastSeen[col] = null;

  for (const row of out) {
    const isRowBlank = columns.every((c) => isEmptyCell(row[c]));
    if (isRowBlank) {
      for (const col of fillCols) lastSeen[col] = null;
      continue;
    }

    for (const col of fillCols) {
      const val = row[col];
      if (!isEmptyCell(val)) {
        const s = String(val).trim();
        if (STATUS_NOISE_VALUES.has(s.toLowerCase())) {
          continue;
        }
        lastSeen[col] = val;
      } else if (lastSeen[col] !== null && lastSeen[col] !== undefined) {
        row[col] = lastSeen[col];
      }
    }
  }
  return out;
}

/**
 * Clean tabular rows: drop empty rows/columns and normalize whole-float ID/phone strings
 * (e.g. `9876543210.0` or integer floats mixed with blanks -> `"9876543210"`).
 */
export function cleanTableData(
  rawRows: Array<Record<string, unknown>>,
  rawColumns: string[]
): { columns: string[]; rows: Array<Record<string, CellValue>>; blankRowsRemoved: number } {
  let blankRowsRemoved = 0;
  const nonBlankRows: Array<Record<string, CellValue>> = [];

  for (const rawRow of rawRows) {
    const cleanedRow: Record<string, CellValue> = {};
    let hasNonEmpty = false;
    for (const col of rawColumns) {
      const cleaned = cleanCellValue(rawRow[col]);
      cleanedRow[col] = cleaned;
      if (cleaned !== null) {
        hasNonEmpty = true;
      }
    }
    if (!hasNonEmpty) {
      blankRowsRemoved++;
    } else {
      nonBlankRows.push(cleanedRow);
    }
  }

  // Keep only columns that have at least one non-null value
  const activeColumns = rawColumns.filter((col) =>
    nonBlankRows.some((row) => row[col] !== null && row[col] !== undefined)
  );

  if (nonBlankRows.length === 0 || activeColumns.length === 0) {
    return { columns: [], rows: [], blankRowsRemoved };
  }

  // Normalize numeric whole-number IDs / phones (removing trailing .0 from XLSX/CSV floats)
  for (const col of activeColumns) {
    if (isMeasureHeader(col)) continue;

    const hintCode = hasStringCodeHint(col);
    let nonNullCount = 0;
    let wholeFloatOrIntStringCount = 0;
    let hasTrailingDotZero = false;
    let hasLongNumeric = false;

    for (const row of nonBlankRows) {
      const v = row[col];
      if (v === null) continue;
      nonNullCount++;

      if (typeof v === "number") {
        if (Number.isInteger(v)) {
          wholeFloatOrIntStringCount++;
          if (Math.abs(v) >= 1_000_000) hasLongNumeric = true;
        }
      } else if (typeof v === "string") {
        const s = v.trim();
        if (/^[+-]?\d+\.0+$/.test(s)) {
          wholeFloatOrIntStringCount++;
          hasTrailingDotZero = true;
          if (s.split(".")[0].replace(/[^0-9]/g, "").length >= 7) hasLongNumeric = true;
        } else if (/^\d+$/.test(s)) {
          wholeFloatOrIntStringCount++;
          if (s.length >= 7) hasLongNumeric = true;
        }
      }
    }

    const shouldStripDotZero =
      nonNullCount > 0 &&
      wholeFloatOrIntStringCount === nonNullCount &&
      (hintCode || hasTrailingDotZero || hasLongNumeric);

    if (shouldStripDotZero) {
      for (const row of nonBlankRows) {
        const v = row[col];
        if (v === null) continue;
        if (typeof v === "number" && Number.isInteger(v)) {
          row[col] = String(v);
        } else if (typeof v === "string") {
          const s = v.trim();
          const m = /^([+-]?\d+)\.0+$/.exec(s);
          if (m) {
            row[col] = m[1];
          }
        }
      }
    }
  }

  const finalColumns = makeUniqueHeaders(activeColumns);
  if (finalColumns.some((c, i) => c !== activeColumns[i])) {
    for (const row of nonBlankRows) {
      const next: Record<string, CellValue> = {};
      activeColumns.forEach((oldCol, idx) => {
        next[finalColumns[idx]] = row[oldCol] ?? null;
      });
      for (const oldCol of Object.keys(row)) {
        delete row[oldCol];
      }
      Object.assign(row, next);
    }
  } else {
    // Strip dropped empty columns from row objects
    const activeSet = new Set(activeColumns);
    for (const row of nonBlankRows) {
      for (const key of Object.keys(row)) {
        if (!activeSet.has(key)) {
          delete row[key];
        }
      }
    }
  }

  return { columns: finalColumns, rows: nonBlankRows, blankRowsRemoved };
}

export function decodeTextWithFallback(bytes: Uint8Array): { text: string; encoding: string } {
  // Strip UTF-8 BOM if present
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const text = new TextDecoder("utf-8").decode(bytes.subarray(3));
    return { text, encoding: "utf-8-sig" };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text, encoding: "utf-8" };
  } catch {
    try {
      const text = new TextDecoder("windows-1252").decode(bytes);
      return { text, encoding: "cp1252" };
    } catch {
      const text = new TextDecoder("latin1").decode(bytes);
      return { text, encoding: "latin-1" };
    }
  }
}

function decodeTextWithSpecificEncoding(bytes: Uint8Array, encoding: string): string {
  const enc = encoding.toLowerCase();
  if (enc === "utf-8-sig" || enc === "utf-8" || enc === "utf8") {
    const slice =
      bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
        ? bytes.subarray(3)
        : bytes;
    return new TextDecoder("utf-8").decode(slice);
  }
  if (enc === "cp1252" || enc === "windows-1252") {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  return new TextDecoder("latin1").decode(bytes);
}

const SLASH_DATE_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s.*)?$/;
const EU_DECIMAL_COMMA_RE = /^[+-]?\d{1,3}(?:\.\d{3})*,\d+$|^[+-]?\d+,\d+$/;

export function detectCsvOptions(bytes: Uint8Array): CsvParseOptions {
  const { text, encoding } = decodeTextWithFallback(bytes);
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
    .slice(0, 30);

  // 1. Delimiter detection by consistency across first 30 lines
  const candidates = [",", ";", "\t", "|"];
  let bestDelimiter = ",";
  let bestScore = -1;

  for (const delim of candidates) {
    const parsed = Papa.parse<string[]>(sampleLines.join("\n"), {
      delimiter: delim,
      header: false,
      skipEmptyLines: true,
    });
    const widths = (parsed.data || []).map((r) => r.length).filter((w) => w > 1);
    if (widths.length === 0) continue;
    const freq = new Map<number, number>();
    for (const w of widths) freq.set(w, (freq.get(w) ?? 0) + 1);
    const maxConsistent = Math.max(...freq.values());
    const avgWidth = widths.reduce((a, b) => a + b, 0) / widths.length;
    const score = maxConsistent * 10 + Math.min(avgWidth, 20);
    if (score > bestScore) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }

  const parsedSample = Papa.parse<string[]>(sampleLines.join("\n"), {
    delimiter: bestDelimiter,
    header: false,
    skipEmptyLines: true,
  });
  const rows = parsedSample.data || [];

  // 2. Header heuristic: first row has strings whereas subsequent rows contain numbers/dates
  let hasHeader = true;
  if (rows.length >= 2) {
    const firstRow = rows[0].map((c) => String(c ?? "").trim());
    const numInFirst = firstRow.filter((v) => /^[+-]?\d+(?:[.,]\d+)?$/.test(v)).length;
    const distinctFirst = new Set(firstRow.filter(Boolean)).size;
    if (numInFirst >= Math.ceil(firstRow.length * 0.6) && distinctFirst < firstRow.length) {
      hasHeader = false;
    }
  }

  // 3. Decimal comma & dayfirst date inference from data cells
  const dataRows = hasHeader ? rows.slice(1) : rows;
  let commaDecimals = 0;
  let dotDecimals = 0;
  let dayFirstHits = 0;
  let monthFirstHits = 0;

  for (const r of dataRows) {
    for (const rawCell of r) {
      const cell = String(rawCell ?? "").trim();
      if (!cell) continue;
      if (bestDelimiter !== "," && EU_DECIMAL_COMMA_RE.test(cell)) {
        commaDecimals++;
      } else if (/^[+-]?\d+\.\d+$/.test(cell)) {
        dotDecimals++;
      }
      const dm = SLASH_DATE_RE.exec(cell);
      if (dm) {
        const p1 = Number(dm[1]);
        const p2 = Number(dm[2]);
        if (p1 > 12 && p2 <= 12) dayFirstHits++;
        else if (p2 > 12 && p1 <= 12) monthFirstHits++;
      }
    }
  }

  const decimal: "." | "," = commaDecimals > dotDecimals && commaDecimals >= 2 ? "," : ".";
  const thousands: "." | "," | null = decimal === "," ? "." : null;
  const dayfirst =
    dayFirstHits > 0 && monthFirstHits === 0
      ? true
      : monthFirstHits > dayFirstHits
      ? false
      : decimal === "," && dayFirstHits >= monthFirstHits
      ? true
      : dayFirstHits > monthFirstHits;

  return {
    delimiter: bestDelimiter,
    encoding,
    decimal,
    thousands,
    dayfirst,
    has_header: hasHeader,
  };
}

function normalizeDecimalCell(val: unknown, opts: CsvParseOptions): unknown {
  if (typeof val !== "string" || opts.decimal !== ",") return val;
  const s = val.trim();
  if (!s) return val;
  if (EU_DECIMAL_COMMA_RE.test(s)) {
    const noThousands = opts.thousands === "." ? s.replace(/\./g, "") : s;
    const normalized = noThousands.replace(",", ".");
    const num = Number(normalized);
    if (Number.isFinite(num)) return num;
  }
  return val;
}

export function loadCsvFromBytes(
  bytes: Uint8Array,
  filename: string,
  options?: CsvParseOptions | null
): {
  tables: Record<string, DataTable>;
  metas: Array<DataTable["meta"]>;
  usedOptions: CsvParseOptions;
  preview: CsvPreviewData;
} {
  const detected = detectCsvOptions(bytes);
  const usedOpts: CsvParseOptions = options ? { ...options } : detected;
  const text = decodeTextWithSpecificEncoding(bytes, usedOpts.encoding);

  const parsed = Papa.parse<string[]>(text, {
    delimiter: usedOpts.delimiter || ",",
    header: false,
    skipEmptyLines: false,
  });

  const criticalErrors = (parsed.errors || []).filter(
    (e) => e.type === "Quotes" && e.code !== "MissingQuotes"
  );
  if (criticalErrors.length > 0 && (!parsed.data || parsed.data.length === 0)) {
    throw new Error(`Invalid CSV format: ${criticalErrors[0].message}`);
  }

  const allRows = (parsed.data || []).filter((r) => Array.isArray(r));
  // Trim trailing completely empty lines parsed by Papa
  while (allRows.length > 0 && allRows[allRows.length - 1].every((c) => isEmptyCell(c))) {
    allRows.pop();
  }
  if (allRows.length === 0) {
    throw new Error("CSV file contains no non-empty rows or columns.");
  }

  const maxCols = Math.max(...allRows.map((r) => r.length));
  if (maxCols === 0) {
    throw new Error("CSV file contains no columns.");
  }

  let headers: string[];
  let dataStartIdx = 0;
  if (usedOpts.has_header) {
    const rawHeader = Array.from({ length: maxCols }, (_, i) => allRows[0][i] ?? "");
    headers = makeUniqueHeaders(rawHeader);
    dataStartIdx = 1;
  } else {
    headers = Array.from({ length: maxCols }, (_, i) => `Column ${i + 1}`);
    dataStartIdx = 0;
  }

  const rawRecords: Array<Record<string, unknown>> = [];
  for (let i = dataStartIdx; i < allRows.length; i++) {
    const rowArr = allRows[i];
    const rec: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = normalizeDecimalCell(rowArr[c] ?? null, usedOpts);
    }
    rawRecords.push(rec);
  }

  const filled = forwardFillTeamIds(rawRecords, headers);
  const { columns, rows, blankRowsRemoved } = cleanTableData(filled, headers);
  if (rows.length === 0 || columns.length === 0) {
    throw new Error("CSV file contains no non-empty rows or columns.");
  }

  const stem = filename.replace(/\.[^.]+$/, "") || "dataset";
  const usedSqlNames = new Set<string>();
  const sqlName = sanitizeSqlIdentifier(stem, 0, usedSqlNames);
  const meta: DataTable["meta"] = {
    name: stem,
    sql_name: sqlName,
    row_count: rows.length,
    column_count: columns.length,
    columns,
    blank_rows_removed: blankRowsRemoved,
    header_row_index: usedOpts.has_header ? 1 : null,
    banner_summary: [],
    object_type: "table",
    primary_keys: [],
    dayfirst: usedOpts.dayfirst,
  };

  const table: DataTable = {
    name: stem,
    sqlName,
    columns,
    rows,
    meta,
  };

  const preview: CsvPreviewData = {
    options: usedOpts,
    columns,
    preview_rows: rows.slice(0, 8),
    total_rows: rows.length,
  };

  return { tables: { [stem]: table }, metas: [meta], usedOptions: usedOpts, preview };
}

/**
 * Detect Excel header row by skipping sparse title/banner rows at the top of a sheet.
 */
function detectExcelHeaderRow(paddedRows: unknown[][]): {
  headerIdx: number | null;
  dataStart: number;
  banners: string[];
} {
  const scanLimit = Math.min(15, paddedRows.length);
  let bestIdx: number | null = null;
  let bestScore = -1;

  for (let i = 0; i < scanLimit; i++) {
    const row = paddedRows[i];
    const nonEmpty = row.filter((v) => !isEmptyCell(v));
    if (nonEmpty.length < 2) continue;

    const strCells = nonEmpty.filter(
      (v) => typeof v === "string" && !/^[+-]?\d+(?:\.\d+)?$/.test(v.trim())
    );
    const distinctCount = new Set(nonEmpty.map((v) => String(v).trim().toLowerCase())).size;

    // Look ahead one row to confirm next row looks like data or another dense row
    const nextRowNonEmpty =
      i + 1 < paddedRows.length ? paddedRows[i + 1].filter((v) => !isEmptyCell(v)).length : 0;

    const score =
      nonEmpty.length * 3 +
      strCells.length * 2 +
      distinctCount * 1.5 +
      (nextRowNonEmpty >= Math.max(2, Math.floor(nonEmpty.length * 0.5)) ? 4 : 0) -
      i * 0.25;

    if (score > bestScore && strCells.length >= Math.max(2, Math.floor(nonEmpty.length * 0.5))) {
      bestScore = score;
      bestIdx = i;
    }
  }

  const banners: string[] = [];
  if (bestIdx !== null && bestIdx > 0) {
    for (let i = 0; i < bestIdx; i++) {
      const joined = paddedRows[i]
        .filter((v) => !isEmptyCell(v))
        .map((v) => String(v).trim())
        .join(" | ");
      if (joined) banners.push(joined);
    }
  }

  if (bestIdx !== null) {
    return { headerIdx: bestIdx, dataStart: bestIdx + 1, banners };
  }
  return { headerIdx: null, dataStart: 0, banners: [] };
}

export function loadXlsxFromBytes(bytes: Uint8Array): {
  tables: Record<string, DataTable>;
  metas: Array<DataTable["meta"]>;
} {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, { type: "array", cellDates: true });
  } catch (err) {
    throw new Error(`Corrupt or unreadable Excel (.xlsx) file: ${(err as Error).message}`);
  }

  if (!wb.SheetNames || wb.SheetNames.length === 0) {
    throw new Error("Excel workbook contains no worksheets.");
  }

  const tables: Record<string, DataTable> = {};
  const metas: Array<DataTable["meta"]> = [];
  const usedSqlNames = new Set<string>();

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: null,
      blankrows: true,
    });

    // Trim trailing empty cells & trailing blank rows
    const trimmedRows: unknown[][] = [];
    let maxWidth = 0;
    for (const row of rawMatrix) {
      const r = Array.isArray(row) ? [...row] : [];
      while (r.length > 0 && isEmptyCell(r[r.length - 1])) {
        r.pop();
      }
      if (r.length > 0) maxWidth = Math.max(maxWidth, r.length);
      trimmedRows.push(r);
    }
    while (trimmedRows.length > 0 && trimmedRows[trimmedRows.length - 1].length === 0) {
      trimmedRows.pop();
    }
    if (trimmedRows.length === 0 || maxWidth === 0) continue;

    const padded = trimmedRows.map((r) => {
      const copy = [...r];
      while (copy.length < maxWidth) copy.push(null);
      return copy;
    });

    const { headerIdx, dataStart, banners } = detectExcelHeaderRow(padded);
    const dataRows = padded.slice(dataStart);
    if (dataRows.length === 0) continue;

    const rawHeaders =
      headerIdx !== null
        ? padded[headerIdx]
        : Array.from({ length: maxWidth }, (_, i) => `Column ${i + 1}`);

    const activeIndices: number[] = [];
    for (let c = 0; c < maxWidth; c++) {
      if (dataRows.some((r) => !isEmptyCell(r[c]))) {
        activeIndices.push(c);
      }
    }
    if (activeIndices.length === 0) continue;

    const headers = makeUniqueHeaders(activeIndices.map((c) => rawHeaders[c]));
    const rawRecords = dataRows.map((r) => {
      const rec: Record<string, unknown> = {};
      activeIndices.forEach((colIdx, i) => {
        rec[headers[i]] = r[colIdx] ?? null;
      });
      return rec;
    });

    const filled = forwardFillTeamIds(rawRecords, headers);
    const { columns, rows, blankRowsRemoved } = cleanTableData(filled, headers);
    if (rows.length === 0 || columns.length === 0) continue;

    const sqlName = sanitizeSqlIdentifier(sheetName, metas.length, usedSqlNames);
    const meta: DataTable["meta"] = {
      name: sheetName,
      sql_name: sqlName,
      row_count: rows.length,
      column_count: columns.length,
      columns,
      blank_rows_removed: blankRowsRemoved,
      header_row_index: headerIdx !== null ? headerIdx + 1 : null,
      banner_summary: banners.slice(0, 6),
      object_type: "table",
      primary_keys: [],
      dayfirst: false,
    };

    tables[sheetName] = { name: sheetName, sqlName, columns, rows, meta };
    metas.push(meta);
  }

  if (metas.length === 0) {
    throw new Error("Excel workbook contains no non-empty tabular worksheets.");
  }
  return { tables, metas };
}

function flattenObject(obj: unknown, prefix = "", depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (obj === null || obj === undefined) return out;
  if (typeof obj !== "object" || Array.isArray(obj) || obj instanceof Date) {
    out[prefix || "value"] =
      Array.isArray(obj) ? JSON.stringify(obj) : obj;
    return out;
  }

  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && depth < 4) {
      Object.assign(out, flattenObject(v, key, depth + 1));
    } else if (Array.isArray(v)) {
      out[key] = v.every((x) => x === null || typeof x !== "object")
        ? v.join(", ")
        : JSON.stringify(v);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function normalizeJsonRecordArray(
  records: unknown[],
  tableName: string,
  index: number,
  usedSqlNames: Set<string>
): DataTable | null {
  const flattened = records
    .filter((r) => r !== null && r !== undefined)
    .map((r) => (typeof r === "object" ? flattenObject(r) : { value: r }));
  if (flattened.length === 0) return null;

  const colSet = new Set<string>();
  for (const rec of flattened) {
    for (const k of Object.keys(rec)) colSet.add(k);
  }
  const rawCols = Array.from(colSet);
  const { columns, rows, blankRowsRemoved } = cleanTableData(flattened, rawCols);
  if (rows.length === 0 || columns.length === 0) return null;

  const sqlName = sanitizeSqlIdentifier(tableName, index, usedSqlNames);
  const meta: DataTable["meta"] = {
    name: tableName,
    sql_name: sqlName,
    row_count: rows.length,
    column_count: columns.length,
    columns,
    blank_rows_removed: blankRowsRemoved,
    header_row_index: null,
    banner_summary: [],
    object_type: "table",
    primary_keys: [],
    dayfirst: false,
  };
  return { name: tableName, sqlName, columns, rows, meta };
}

export function loadJsonFromBytes(
  bytes: Uint8Array,
  filename: string
): { tables: Record<string, DataTable>; metas: Array<DataTable["meta"]> } {
  const { text } = decodeTextWithFallback(bytes);
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("JSON file is empty.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Attempt JSONL / NDJSON line-by-line
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const items: unknown[] = [];
    for (const line of lines) {
      try {
        items.push(JSON.parse(line));
      } catch (err) {
        throw new Error(`Invalid JSON / JSONL syntax: ${(err as Error).message}`);
      }
    }
    parsed = items;
  }

  const stem = filename.replace(/\.[^.]+$/, "") || "dataset";
  const usedSqlNames = new Set<string>();
  const tables: Record<string, DataTable> = {};
  const metas: Array<DataTable["meta"]> = [];

  if (Array.isArray(parsed)) {
    const dt = normalizeJsonRecordArray(parsed, stem, 0, usedSqlNames);
    if (dt) {
      tables[dt.name] = dt;
      metas.push(dt.meta);
    }
  } else if (parsed !== null && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    const arrayEntries = Object.entries(obj).filter(([, v]) => Array.isArray(v) && (v as unknown[]).length > 0);
    if (arrayEntries.length > 0) {
      for (const [key, arr] of arrayEntries) {
        const tname = arrayEntries.length === 1 && key.toLowerCase() === "data" ? stem : key;
        const dt = normalizeJsonRecordArray(arr as unknown[], tname, metas.length, usedSqlNames);
        if (dt) {
          tables[dt.name] = dt;
          metas.push(dt.meta);
        }
      }
    } else {
      const dt = normalizeJsonRecordArray([obj], stem, 0, usedSqlNames);
      if (dt) {
        tables[dt.name] = dt;
        metas.push(dt.meta);
      }
    }
  } else {
    throw new Error("JSON file must contain an array of records or a structured object.");
  }

  if (metas.length === 0) {
    throw new Error("JSON file contains no usable tabular records.");
  }
  return { tables, metas };
}

export async function loadSqliteFromBytes(bytes: Uint8Array): Promise<{
  tables: Record<string, DataTable>;
  metas: Array<DataTable["meta"]>;
  declaredFks: DeclaredForeignKey[];
}> {
  const initSqlJsModule = (await import("sql.js")).default;
  const isBrowserOrWorker =
    typeof window !== "undefined" || (typeof self !== "undefined" && typeof process === "undefined");
  const SQL = await initSqlJsModule(
    isBrowserOrWorker
      ? {
          locateFile: (file: string) =>
            file.endsWith(".wasm") ? `/sqljs/${file === "sql-wasm.wasm" ? "sql-wasm-browser.wasm" : file}` : `/sqljs/${file}`,
        }
      : undefined
  );

  let db: InstanceType<typeof SQL.Database>;
  try {
    db = new SQL.Database(bytes);
  } catch (err) {
    throw new Error(`Corrupt or invalid SQLite database: ${(err as Error).message}`);
  }

  const tables: Record<string, DataTable> = {};
  const metas: Array<DataTable["meta"]> = [];
  const declaredFks: DeclaredForeignKey[] = [];
  const pksByTable: Record<string, string[]> = {};
  const usedSqlNames = new Set<string>();

  try {
    const objRes = db.exec(
      "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY CASE WHEN type='table' THEN 0 ELSE 1 END, name"
    );
    const objects: Array<{ name: string; type: "table" | "view" }> = [];
    if (objRes.length > 0) {
      for (const row of objRes[0].values) {
        objects.push({
          name: String(row[0]),
          type: String(row[1]) === "view" ? "view" : "table",
        });
      }
    }
    if (objects.length === 0) {
      throw new Error("SQLite database contains no user tables or views.");
    }

    // Pass 1: Read declared primary keys for tables & views
    for (const obj of objects) {
      const pragmaRes = db.exec(`PRAGMA table_info(${quoteIdentifier(obj.name)})`);
      const pkItems: Array<{ name: string; order: number }> = [];
      if (pragmaRes.length > 0) {
        for (const r of pragmaRes[0].values) {
          const pkOrder = Number(r[5] ?? 0);
          if (pkOrder > 0) {
            pkItems.push({ name: String(r[1]), order: pkOrder });
          }
        }
      }
      pkItems.sort((a, b) => a.order - b.order);
      pksByTable[obj.name] = pkItems.map((p) => p.name);
    }

    // Pass 2: Read rows & declared foreign keys
    for (const obj of objects) {
      let queryRes;
      try {
        queryRes = db.exec(`SELECT * FROM ${quoteIdentifier(obj.name)}`);
      } catch (err) {
        throw new Error(`Failed to read SQLite ${obj.type} '${obj.name}': ${(err as Error).message}`);
      }

      let rawCols: string[] = [];
      let rawRecords: Array<Record<string, unknown>> = [];

      if (queryRes.length > 0) {
        rawCols = queryRes[0].columns;
        rawRecords = queryRes[0].values.map((vals) => {
          const rec: Record<string, unknown> = {};
          rawCols.forEach((col, i) => {
            rec[col] = vals[i] instanceof Uint8Array ? `[${vals[i].length} bytes]` : vals[i];
          });
          return rec;
        });
      } else {
        // Empty table or zero rows: fetch column names via PRAGMA
        const infoRes = db.exec(`PRAGMA table_info(${quoteIdentifier(obj.name)})`);
        if (infoRes.length > 0) {
          rawCols = infoRes[0].values.map((r) => String(r[1]));
        }
      }

      const { columns, rows, blankRowsRemoved } = cleanTableData(rawRecords, rawCols);
      const effectiveCols = columns.length > 0 ? columns : makeUniqueHeaders(rawCols);
      const sqlName = sanitizeSqlIdentifier(obj.name, metas.length, usedSqlNames);
      const meta: DataTable["meta"] = {
        name: obj.name,
        sql_name: sqlName,
        row_count: rows.length,
        column_count: effectiveCols.length,
        columns: effectiveCols,
        blank_rows_removed: blankRowsRemoved,
        header_row_index: null,
        banner_summary: [],
        object_type: obj.type,
        primary_keys: pksByTable[obj.name] ?? [],
        dayfirst: false,
      };
      tables[obj.name] = { name: obj.name, sqlName, columns: effectiveCols, rows, meta };
      metas.push(meta);

      if (obj.type === "table") {
        const fkRes = db.exec(`PRAGMA foreign_key_list(${quoteIdentifier(obj.name)})`);
        if (fkRes.length > 0) {
          for (const fk of fkRes[0].values) {
            const targetTable = fk[2] ? String(fk[2]) : "";
            const fromCol = fk[3] ? String(fk[3]) : "";
            let toCol = fk[4] ? String(fk[4]) : "";
            if (!toCol && targetTable && pksByTable[targetTable]?.length) {
              toCol = pksByTable[targetTable][0];
            }
            if (targetTable && fromCol && toCol) {
              declaredFks.push({
                from_table: obj.name,
                from_column: fromCol,
                to_table: targetTable,
                to_column: toCol,
              });
            }
          }
        }
      }
    }
  } finally {
    db.close();
  }

  return { tables, metas, declaredFks };
}

export async function ingestUploadedBytes(
  bytes: Uint8Array,
  filename: string,
  csvOptions?: CsvParseOptions | null,
  onProgress?: ProgressCallback
): Promise<{
  ingest: IngestResult;
  csvPreview: CsvPreviewData | null;
}> {
  onProgress?.("Validating file", 10);
  const ext = validateExtension(filename);
  validateFileSizeForDevice(bytes.byteLength);
  validateMagicBytes(bytes, ext);
  const { label } = detectFileTypeLabel(ext);

  onProgress?.(`Parsing ${label}`, 30);

  if (ext === ".csv") {
    const { tables, metas, usedOptions, preview } = loadCsvFromBytes(bytes, filename, csvOptions);
    return {
      ingest: {
        tables,
        metas,
        declaredFks: [],
        csvOptions: usedOptions,
        rawCsvBytes: bytes,
        formatLabel: label,
        fileSizeBytes: bytes.byteLength,
      },
      csvPreview: preview,
    };
  }

  if (ext === ".xlsx") {
    const { tables, metas } = loadXlsxFromBytes(bytes);
    return {
      ingest: {
        tables,
        metas,
        declaredFks: [],
        csvOptions: null,
        formatLabel: label,
        fileSizeBytes: bytes.byteLength,
      },
      csvPreview: null,
    };
  }

  if (ext === ".json") {
    const { tables, metas } = loadJsonFromBytes(bytes, filename);
    return {
      ingest: {
        tables,
        metas,
        declaredFks: [],
        csvOptions: null,
        formatLabel: label,
        fileSizeBytes: bytes.byteLength,
      },
      csvPreview: null,
    };
  }

  if (ext === ".sqlite" || ext === ".db" || ext === ".sqlite3") {
    const { tables, metas, declaredFks } = await loadSqliteFromBytes(bytes);
    return {
      ingest: {
        tables,
        metas,
        declaredFks,
        csvOptions: null,
        formatLabel: label,
        fileSizeBytes: bytes.byteLength,
      },
      csvPreview: null,
    };
  }

  if (ext === ".parquet") {
    const { tables, metas } = await loadParquetFromBytes(bytes, filename);
    return {
      ingest: {
        tables,
        metas,
        declaredFks: [],
        csvOptions: null,
        formatLabel: label,
        fileSizeBytes: bytes.byteLength,
      },
      csvPreview: null,
    };
  }

  throw new Error(`Unsupported extension: ${ext}`);
}

function normalizeParquetCell(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") {
    return val <= Number.MAX_SAFE_INTEGER && val >= Number.MIN_SAFE_INTEGER
      ? Number(val)
      : val.toString();
  }
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  if (val instanceof Uint8Array) return new TextDecoder("utf-8", { fatal: false }).decode(val);
  if (Array.isArray(val) || typeof val === "object") return JSON.stringify(val);
  return val;
}

export async function loadParquetFromBytes(
  bytes: Uint8Array,
  filename: string
): Promise<{ tables: Record<string, DataTable>; metas: Array<DataTable["meta"]> }> {
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let metaHeader;
  try {
    metaHeader = parquetMetadata(arrayBuffer);
  } catch (err) {
    throw new Error(`Corrupt or invalid Parquet metadata: ${(err as Error).message}`);
  }

  let rawObjects: Array<Record<string, unknown>>;
  try {
    rawObjects = await parquetReadObjects({ file: arrayBuffer, utf8: true });
  } catch (err) {
    throw new Error(`Failed to decode Parquet file locally: ${(err as Error).message}`);
  }

  if (!rawObjects || rawObjects.length === 0) {
    throw new Error("Parquet file contains 0 rows.");
  }

  const schemaCols = (metaHeader.schema || [])
    .slice(1)
    .filter((el) => el.num_children === undefined || el.num_children === 0)
    .map((el) => el.name);
  const discoveredCols =
    schemaCols.length > 0 ? schemaCols : Array.from(new Set(rawObjects.flatMap((r) => Object.keys(r))));

  const normalizedRows = rawObjects.map((rec) => {
    const out: Record<string, unknown> = {};
    for (const c of discoveredCols) {
      out[c] = normalizeParquetCell(rec[c]);
    }
    return out;
  });

  const { columns, rows, blankRowsRemoved } = cleanTableData(normalizedRows, discoveredCols);
  if (rows.length === 0 || columns.length === 0) {
    throw new Error("Parquet file contains no non-empty rows or columns.");
  }

  const stem = filename.replace(/\.[^.]+$/, "") || "dataset";
  const usedSqlNames = new Set<string>();
  const sqlName = sanitizeSqlIdentifier(stem, 0, usedSqlNames);
  const meta: DataTable["meta"] = {
    name: stem,
    sql_name: sqlName,
    row_count: rows.length,
    column_count: columns.length,
    columns,
    blank_rows_removed: blankRowsRemoved,
    header_row_index: null,
    banner_summary: [],
    object_type: "table",
    primary_keys: [],
    dayfirst: false,
  };

  return {
    tables: { [stem]: { name: stem, sqlName, columns, rows, meta } },
    metas: [meta],
  };
}

/**
 * DuckDB-powered table explorer with safe parameterized filter, sort, group-by,
 * and strict PII masking (including blocking min/max/sum/avg on protected columns).
 */

import type { AggFunc, ColumnSchema, ExplorerFilter, ExplorerResponse } from "../types";
import { applyColumnMask, quoteIdentifier } from "./security";
import type { CellValue, DataTable, SqlResultRow, SqlRunner } from "./types";

export function toJsonSafeValue(val: unknown): CellValue {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val === "boolean") return val;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  return String(val);
}

export interface ExplorerQueryParams {
  table: DataTable;
  schemaCols: ColumnSchema[];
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
  /** Optional per-column raw -> clean value lookup (e.g. cleaned city spellings) */
  cleanValueMaps?: Record<string, Record<string, string>>;
}

function buildMappedSqlExpr(col: string, cleanMap?: Record<string, string>): string {
  const qcol = quoteIdentifier(col);
  if (!cleanMap) return qcol;
  const changed = Object.entries(cleanMap).filter(([raw, clean]) => raw.trim() !== clean);
  if (changed.length === 0) return qcol;
  const whens = changed
    .map(([raw, clean]) => {
      const rEsc = raw.trim().replace(/'/g, "''");
      const cEsc = clean.replace(/'/g, "''");
      return `WHEN TRIM(CAST(${qcol} AS VARCHAR)) = '${rEsc}' THEN '${cEsc}'`;
    })
    .join(" ");
  return `CASE ${whens} ELSE CAST(${qcol} AS VARCHAR) END`;
}

export async function queryTableExplorer(
  runner: SqlRunner,
  opts: ExplorerQueryParams
): Promise<ExplorerResponse> {
  const {
    table,
    schemaCols,
    search,
    filters = [],
    sortBy,
    sortDir = "asc",
    groupBy,
    aggColumn,
    aggFunc = "count",
    page = 1,
    pageSize = 25,
    maskPii = true,
    cleanValueMaps = {},
  } = opts;

  const colSet = new Set(table.columns);
  const colMetaMap = new Map(schemaCols.map((c) => [c.column, c]));
  const sqlTable = quoteIdentifier(table.sqlName);
  const exprFor = (c: string) => buildMappedSqlExpr(c, cleanValueMaps[c]);

  const whereClauses: string[] = [];
  const params: Array<string | number | boolean | null> = [];

  if (search && search.trim()) {
    const needle = `%${search.trim()}%`;
    const orParts = table.columns.map((c) => `CAST(${exprFor(c)} AS VARCHAR) ILIKE ?`);
    if (orParts.length > 0) {
      whereClauses.push(`(${orParts.join(" OR ")})`);
      for (let i = 0; i < orParts.length; i++) params.push(needle);
    }
  }

  for (const flt of filters) {
    const col = flt.column || "";
    const op = flt.op || "contains";
    const val = flt.value ?? "";
    if (!colSet.has(col)) {
      throw new Error(`Unknown filter column '${col}'.`);
    }
    const qcol = exprFor(col);
    if (op === "is_null") {
      whereClauses.push(`(${qcol} IS NULL OR TRIM(CAST(${qcol} AS VARCHAR)) = '')`);
    } else if (op === "not_null") {
      whereClauses.push(`(${qcol} IS NOT NULL AND TRIM(CAST(${qcol} AS VARCHAR)) <> '')`);
    } else if (op === "contains") {
      whereClauses.push(`CAST(${qcol} AS VARCHAR) ILIKE ?`);
      params.push(`%${val}%`);
    } else if (op === "eq") {
      whereClauses.push(`CAST(${qcol} AS VARCHAR) = ?`);
      params.push(val);
    } else if (op === "neq") {
      whereClauses.push(`COALESCE(CAST(${qcol} AS VARCHAR), '') <> ?`);
      params.push(val);
    } else if (op === "gt" || op === "lt" || op === "gte" || op === "lte") {
      const sqlOp = { gt: ">", lt: "<", gte: ">=", lte: "<=" }[op];
      const numVal = Number(val);
      if (val.trim() !== "" && Number.isFinite(numVal)) {
        whereClauses.push(`TRY_CAST(${qcol} AS DOUBLE) ${sqlOp} ?`);
        params.push(numVal);
      } else {
        whereClauses.push(`CAST(${qcol} AS VARCHAR) ${sqlOp} ?`);
        params.push(val);
      }
    }
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const safeDir = String(sortDir).toLowerCase() === "desc" ? "DESC" : "ASC";
  const limit = Math.max(1, Math.min(100, Math.floor(pageSize)));
  const currentPage = Math.max(1, Math.floor(page));
  const offset = (currentPage - 1) * limit;

  if (groupBy) {
    if (!colSet.has(groupBy)) {
      throw new Error(`Unknown group_by column '${groupBy}'.`);
    }
    const qg = quoteIdentifier(groupBy);
    const qgExpr = exprFor(groupBy);

    let aggAlias = "row_count";
    let aggExpr = "COUNT(*)";
    if (aggFunc !== "count" && aggColumn) {
      if (!colSet.has(aggColumn)) {
        throw new Error(`Unknown aggregation column '${aggColumn}'.`);
      }
      const targetMeta = colMetaMap.get(aggColumn);
      const isProtected =
        targetMeta?.type === "personal_data" || Boolean(targetMeta?.mask_by_default);
      if (maskPii && isProtected) {
        throw new Error(
          `Only 'count' aggregation is allowed on masked or personal column '${aggColumn}' while PII masking is enabled.`
        );
      }
      const qa = quoteIdentifier(aggColumn);
      const sqlFn = { sum: "SUM", avg: "AVG", min: "MIN", max: "MAX" }[aggFunc];
      if (aggFunc === "sum" || aggFunc === "avg") {
        aggExpr = `ROUND(${sqlFn}(TRY_CAST(${qa} AS DOUBLE)), 2)`;
      } else {
        aggExpr = `${sqlFn}(${qa})`;
      }
      aggAlias = `${aggFunc}_${aggColumn}`;
    }

    const countSql = `SELECT COUNT(*) AS cnt FROM (SELECT COALESCE(NULLIF(TRIM(CAST(${qgExpr} AS VARCHAR)), ''), '(Missing)') AS grp FROM ${sqlTable} ${whereSql} GROUP BY 1)`;
    const countRows = await runner.query(countSql, params);
    const totalRows = Number(countRows[0]?.cnt ?? 0);

    let orderSql = `ORDER BY ${quoteIdentifier(aggAlias)} DESC, 1 ASC`;
    if (sortBy === groupBy) {
      orderSql = `ORDER BY 1 ${safeDir}`;
    } else if (sortBy === aggAlias) {
      orderSql = `ORDER BY 2 ${safeDir}, 1 ASC`;
    }

    const querySql = `SELECT COALESCE(NULLIF(TRIM(CAST(${qgExpr} AS VARCHAR)), ''), '(Missing)') AS ${qg}, ${aggExpr} AS ${quoteIdentifier(
      aggAlias
    )} FROM ${sqlTable} ${whereSql} GROUP BY 1 ${orderSql} LIMIT ? OFFSET ?`;

    const rawRes: SqlResultRow[] = await runner.query(querySql, [...params, limit, offset]);
    const outCols = [groupBy, aggAlias];
    const rows = rawRes.map((rec) => {
      const cleaned: Record<string, string | number | boolean | null> = {};
      for (const k of outCols) {
        let val = toJsonSafeValue(rec[k]);
        if (maskPii && k === groupBy && val !== "(Missing)") {
          val = toJsonSafeValue(applyColumnMask(val, colMetaMap.get(groupBy), groupBy));
        }
        cleaned[k] = val;
      }
      return cleaned;
    });

    return {
      mode: "grouped",
      table: table.name,
      columns: outCols,
      rows,
      total_rows: totalRows,
      page: currentPage,
      page_size: limit,
      total_pages: Math.max(1, Math.ceil(totalRows / limit)),
      mask_pii: maskPii,
    };
  }

  // Standard row explorer
  const countSql = `SELECT COUNT(*) AS cnt FROM ${sqlTable} ${whereSql}`;
  const countRes = await runner.query(countSql, params);
  const totalRows = Number(countRes[0]?.cnt ?? 0);

  let orderSql = "";
  if (sortBy) {
    if (!colSet.has(sortBy)) {
      throw new Error(`Unknown sort column '${sortBy}'.`);
    }
    orderSql = `ORDER BY ${exprFor(sortBy)} ${safeDir} NULLS LAST`;
  }

  const selectCols = table.columns
    .map((c) => {
      const expr = exprFor(c);
      const q = quoteIdentifier(c);
      return expr === q ? q : `${expr} AS ${q}`;
    })
    .join(", ");
  const querySql = `SELECT ${selectCols} FROM ${sqlTable} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`;
  const rawRes = await runner.query(querySql, [...params, limit, offset]);

  const rows = rawRes.map((rec) => {
    const cleaned: Record<string, string | number | boolean | null> = {};
    for (const k of table.columns) {
      let val = toJsonSafeValue(rec[k]);
      if (maskPii) {
        val = toJsonSafeValue(applyColumnMask(val, colMetaMap.get(k), k));
      }
      cleaned[k] = val;
    }
    return cleaned;
  });

  return {
    mode: "rows",
    table: table.name,
    columns: table.columns,
    rows,
    total_rows: totalRows,
    page: currentPage,
    page_size: limit,
    total_pages: Math.max(1, Math.ceil(totalRows / limit)),
    mask_pii: maskPii,
  };
}

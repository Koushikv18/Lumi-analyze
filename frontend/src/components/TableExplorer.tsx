"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Filter,
  Group,
  Plus,
  Search,
  X,
} from "lucide-react";
import { queryExplorer } from "@/lib/browserSession";
import type {
  AggFunc,
  ExplorerFilter,
  ExplorerResponse,
  FilterOp,
  SchemaResponse,
  TableSummary,
} from "@/lib/types";

interface TableExplorerProps {
  sessionId: string;
  tables: TableSummary[];
  schema: SchemaResponse;
  refreshToken?: string;
}

export function TableExplorer({ sessionId, tables, schema, refreshToken }: TableExplorerProps) {
  const [selectedTable, setSelectedTable] = useState<string>(tables[0]?.name ?? "");
  const [search, setSearch] = useState<string>("");
  const [filters, setFilters] = useState<ExplorerFilter[]>([]);
  const [sortBy, setSortBy] = useState<string>("");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [groupBy, setGroupBy] = useState<string>("");
  const [aggFunc, setAggFunc] = useState<AggFunc>("count");
  const [aggCol, setAggCol] = useState<string>("");
  const [maskPii, setMaskPii] = useState<boolean>(true);
  const [page, setPage] = useState<number>(1);
  const [result, setResult] = useState<ExplorerResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const activeTableMeta = tables.find((t) => t.name === selectedTable) ?? tables[0];
  const columns = activeTableMeta?.columns ?? [];
  const tableSchemaCols = schema.tables[activeTableMeta?.name ?? ""] ?? [];
  const protectedColSet = new Set(
    tableSchemaCols
      .filter((c) => c.type === "personal_data" || c.mask_by_default)
      .map((c) => c.column)
  );
  const numericCols = tableSchemaCols
    .filter((c) => c.type === "number" && (!maskPii || !protectedColSet.has(c.column)))
    .map((c) => c.column);
  const allowedAggCols = (numericCols.length > 0 ? numericCols : columns).filter(
    (c) => !maskPii || !protectedColSet.has(c)
  );

  const runQuery = useCallback(
    async (targetPage = page) => {
      if (!activeTableMeta) return;
      setLoading(true);
      setError(null);
      try {
        const res = await queryExplorer({
          table: activeTableMeta.name,
          search: search || undefined,
          filters: filters.filter((f) => f.column && (f.op === "is_null" || f.op === "not_null" || f.value !== "")),
          sortBy: sortBy || undefined,
          sortDir,
          groupBy: groupBy || undefined,
          aggFunc,
          aggColumn: aggFunc !== "count" && aggCol ? aggCol : undefined,
          page: targetPage,
          pageSize: 25,
          maskPii,
        });
        setResult(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Query failed.");
      } finally {
        setLoading(false);
      }
    },
    [sessionId, activeTableMeta, search, filters, sortBy, sortDir, groupBy, aggFunc, aggCol, page, maskPii, refreshToken]
  );

  useEffect(() => {
    void runQuery(page);
  }, [runQuery, page]);

  const handleTableSwitch = (nextTable: string) => {
    setSelectedTable(nextTable);
    setFilters([]);
    setSortBy("");
    setGroupBy("");
    setAggFunc("count");
    setAggCol("");
    setSearch("");
    setPage(1);
  };

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir("asc");
    }
    setPage(1);
  };

  const addFilter = () => {
    if (!columns.length) return;
    setFilters((prev) => [...prev, { column: columns[0], op: "contains", value: "" }]);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <select
              aria-label="Explorer table"
              value={activeTableMeta?.name ?? ""}
              onChange={(e) => handleTableSwitch(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
            >
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} ({t.row_count.toLocaleString()} rows)
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-4 w-4 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search across columns..."
                className="rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-sm text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={addFilter}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Filter className="h-3.5 w-3.5" />
              Add Filter
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setMaskPii((m) => !m);
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
              maskPii
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-amber-200 bg-amber-50 text-amber-800"
            }`}
          >
            {maskPii ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {maskPii ? "Personal info hidden" : "Showing full values"}
          </button>
        </div>

        {/* Group-By Controls */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs">
          <span className="inline-flex items-center gap-1 font-medium text-slate-600">
            <Group className="h-3.5 w-3.5 text-indigo-600" />
            Group by:
          </span>
          <select
            aria-label="Group by column"
            value={groupBy}
            onChange={(e) => {
              setGroupBy(e.target.value);
              setSortBy("");
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
          >
            <option value="">None (raw rows)</option>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          {groupBy && (
            <>
              <select
                aria-label="Aggregate function"
                value={aggFunc}
                onChange={(e) => {
                  const fn = e.target.value as AggFunc;
                  setAggFunc(fn);
                  if (fn !== "count" && !aggCol && numericCols.length > 0) {
                    setAggCol(numericCols[0]);
                  }
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
              >
                <option value="count">COUNT (*)</option>
                <option value="sum">SUM</option>
                <option value="avg">AVG</option>
                <option value="min">MIN</option>
                <option value="max">MAX</option>
              </select>

              {aggFunc !== "count" && (
                <select
                  aria-label="Aggregate target column"
                  value={aggCol}
                  onChange={(e) => {
                    setAggCol(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                >
                  <option value="">Select column...</option>
                  {allowedAggCols.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
        </div>

        {/* Active Filters */}
        {filters.length > 0 && (
          <div className="space-y-2 border-t border-slate-100 pt-3">
            {filters.map((flt, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={flt.column}
                  onChange={(e) => {
                    const next = [...filters];
                    next[idx] = { ...flt, column: e.target.value };
                    setFilters(next);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 px-2 py-1"
                >
                  {columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>

                <select
                  value={flt.op}
                  onChange={(e) => {
                    const next = [...filters];
                    next[idx] = { ...flt, op: e.target.value as FilterOp };
                    setFilters(next);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 px-2 py-1"
                >
                  <option value="contains">contains</option>
                  <option value="eq">equals</option>
                  <option value="neq">not equals</option>
                  <option value="gt">&gt;</option>
                  <option value="gte">&gt;=</option>
                  <option value="lt">&lt;</option>
                  <option value="lte">&lt;=</option>
                  <option value="is_null">is empty</option>
                  <option value="not_null">is not empty</option>
                </select>

                {flt.op !== "is_null" && flt.op !== "not_null" && (
                  <input
                    type="text"
                    value={flt.value}
                    onChange={(e) => {
                      const next = [...filters];
                      next[idx] = { ...flt, value: e.target.value };
                      setFilters(next);
                      setPage(1);
                    }}
                    placeholder="Value..."
                    className="rounded-lg border border-slate-300 px-2.5 py-1"
                  />
                )}

                <button
                  type="button"
                  onClick={() => {
                    setFilters((prev) => prev.filter((_, i) => i !== idx));
                    setPage(1);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={addFilter}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-700"
            >
              <Plus className="h-3 w-3" /> Add another condition
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {error}
        </div>
      )}

      {/* Results Table */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr>
                {(result?.columns ?? columns).map((col) => (
                  <th
                    key={col}
                    onClick={() => toggleSort(col)}
                    className="cursor-pointer whitespace-nowrap px-4 py-3 font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    <span className="inline-flex items-center gap-1">
                      {col}
                      <ArrowDownUp
                        className={`h-3 w-3 ${
                          sortBy === col ? "text-indigo-600" : "text-slate-400"
                        }`}
                      />
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !result ? (
                <tr>
                  <td colSpan={Math.max(1, columns.length)} className="px-4 py-8 text-center text-slate-500">
                    Running DuckDB query...
                  </td>
                </tr>
              ) : result && result.rows.length === 0 ? (
                <tr>
                  <td colSpan={Math.max(1, result.columns.length)} className="px-4 py-8 text-center text-slate-500">
                    No matching rows found.
                  </td>
                </tr>
              ) : (
                result?.rows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-slate-50/70">
                    {result.columns.map((col) => {
                      const val = row[col];
                      return (
                        <td
                          key={col}
                          className="max-w-xs truncate whitespace-nowrap px-4 py-2.5 text-slate-700"
                          title={val !== null && val !== undefined ? String(val) : ""}
                        >
                          {val === null || val === undefined || val === "" ? (
                            <span className="text-slate-300">—</span>
                          ) : (
                            String(val)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {result && (
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50/70 px-4 py-3 text-xs text-slate-600">
            <span>
              {result.total_rows.toLocaleString()} {result.mode === "grouped" ? "groups" : "rows"} ·
              Page {result.page} of {result.total_pages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> Prev
              </button>
              <button
                type="button"
                disabled={page >= result.total_pages || loading}
                onClick={() => setPage((p) => Math.min(result.total_pages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium hover:bg-slate-100 disabled:opacity-40"
              >
                Next <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, Copy, Database, Layers, Rows3 } from "lucide-react";
import type { OverviewResponse, TableSummary } from "@/lib/types";

interface OverviewDashboardProps {
  overview: OverviewResponse;
  tables: TableSummary[];
  selectedTable: string;
  onSelectTable: (table: string) => void;
}

export function OverviewDashboard({
  overview,
  tables,
  selectedTable,
  onSelectTable,
}: OverviewDashboardProps) {
  const { kpis } = overview;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Automatic Database Overview</h2>
          <p className="text-xs text-slate-500">
            {overview.excluded_rollups.length > 0 && selectedTable === ""
              ? `Excluding detected rollup table(s): ${overview.excluded_rollups.join(", ")} from aggregate totals.`
              : "Computed dynamically from detected schema and local DuckDB queries."}
          </p>
        </div>

        <select
          aria-label="Filter overview by table"
          value={selectedTable}
          onChange={(e) => onSelectTable(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
        >
          <option value="">All Active Tables ({kpis.active_table_count})</option>
          {tables.map((t) => (
            <option key={t.name} value={t.name}>
              {t.name} ({t.row_count.toLocaleString()} rows)
            </option>
          ))}
        </select>
      </div>

      {/* KPI Row */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Rows</span>
            <Rows3 className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {kpis.total_rows.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Across {kpis.active_table_count} active table(s)
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Tables &amp; Columns</span>
            <Database className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {kpis.active_table_count} / {kpis.total_table_count}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.total_columns.toLocaleString()} total columns in scope
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Missing Cells</span>
            <AlertTriangle className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {kpis.missing_cells.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-slate-500">{kpis.missing_pct}% of cells in scope</p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Exact Duplicate Rows</span>
            <Copy className="h-4 w-4 text-rose-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900">
            {kpis.duplicate_rows.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-slate-500">Within-table identical rows</p>
        </div>
      </div>

      {/* Time Trends (only if date columns exist) */}
      {overview.time_trends.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          {overview.time_trends.map((trend) => (
            <div
              key={`${trend.table}-${trend.column}`}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Trend Over Time: {trend.column}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {trend.table} · by {trend.granularity} ({trend.min_date} to {trend.max_date})
                  </p>
                </div>
                <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
                  {trend.total_records.toLocaleString()} dated rows
                </span>
              </div>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={trend.series}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="period" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Area
                      type="monotone"
                      dataKey="count"
                      stroke="#4f46e5"
                      fill="#e0e7ff"
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Multi-table volume chart */}
      {overview.table_summaries.length > 1 && selectedTable === "" && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Layers className="h-4 w-4 text-indigo-600" />
                Row Counts by Table
              </h3>
              <p className="text-xs text-slate-500">
                Comparing active tables ({overview.table_summaries.filter((t) => !t.excluded_rollup).length} active)
              </p>
            </div>
          </div>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={overview.table_summaries.filter((t) => !t.excluded_rollup).slice(0, 20)}
                margin={{ bottom: 60 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="table"
                  tick={{ fontSize: 10 }}
                  angle={-35}
                  textAnchor="end"
                  interval={0}
                />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="row_count" fill="#4f46e5" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Numeric Distributions */}
      {overview.numeric_distributions.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          {overview.numeric_distributions.map((dist) => (
            <div
              key={`${dist.table}-${dist.column}`}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Distribution: {dist.column}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {dist.table} · n={dist.count.toLocaleString()}
                  </p>
                </div>
                <div className="flex gap-2 text-[11px] text-slate-600">
                  <span className="rounded bg-slate-100 px-2 py-0.5">min {dist.min}</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5">med {dist.median}</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5">mean {dist.mean}</span>
                  <span className="rounded bg-slate-100 px-2 py-0.5">max {dist.max}</span>
                </div>
              </div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dist.histogram}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="range" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Top Categories */}
      {overview.top_categories.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-2">
          {overview.top_categories.map((cat) => (
            <div
              key={`${cat.table}-${cat.column}`}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Top Categories: {cat.column}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {cat.table} · {cat.unique_count.toLocaleString()} unique values
                    {cat.unreviewed_count && cat.unreviewed_count > 0 ? (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                        {cat.unreviewed_count} unreviewed
                      </span>
                    ) : null}
                  </p>
                </div>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={cat.values} layout="vertical" margin={{ left: 16, right: 16 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" tick={{ fontSize: 11 }} />
                    <YAxis
                      dataKey="label"
                      type="category"
                      width={150}
                      tick={{ fontSize: 10 }}
                      tickFormatter={(v: string) => (v.length > 22 ? `${v.slice(0, 21)}…` : v)}
                    />
                    <Tooltip />
                    <Bar dataKey="count" fill="#10b981" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Missing Values & Table Quality */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Missing Values Profile</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Columns with the highest missing counts in the current scope.
          </p>
          {overview.missing_columns.length === 0 ? (
            <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-xs text-emerald-700">
              No missing values detected in the selected scope.
            </p>
          ) : (
            <div className="mt-3 max-h-72 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Table</th>
                    <th className="py-2 pr-3">Column</th>
                    <th className="py-2 pr-3">Missing</th>
                    <th className="py-2">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.missing_columns.map((m) => (
                    <tr key={`${m.table}-${m.column}`}>
                      <td className="py-2 pr-3 font-medium text-slate-800">{m.table}</td>
                      <td className="py-2 pr-3 text-slate-700">{m.column}</td>
                      <td className="py-2 pr-3 text-slate-600">
                        {m.missing_count.toLocaleString()}
                      </td>
                      <td className="py-2 text-amber-700 font-medium">{m.missing_pct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Per-Table Summary</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Row counts, missingness, and exact duplicate rows per table.
          </p>
          <div className="mt-3 max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Table</th>
                  <th className="py-2 pr-3">Rows</th>
                  <th className="py-2 pr-3">Missing</th>
                  <th className="py-2">Dups</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.table_summaries.map((t) => (
                  <tr key={t.table} className={t.excluded_rollup ? "opacity-60" : ""}>
                    <td className="py-2 pr-3 font-medium text-slate-800">
                      {t.table}
                      {t.excluded_rollup && (
                        <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">
                          rollup excluded
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-700">{t.row_count.toLocaleString()}</td>
                    <td className="py-2 pr-3 text-slate-600">{t.missing_pct}%</td>
                    <td className="py-2 text-slate-600">{t.duplicate_rows}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

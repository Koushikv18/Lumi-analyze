"use client";

import type { OverviewResponse } from "@/lib/types";
import { DailyBarChart, HorizontalCountChart } from "./CleanCharts";

interface ColumnStatsPanelProps {
  overview: OverviewResponse;
}

export function ColumnStatsPanel({ overview }: ColumnStatsPanelProps) {
  const { kpis } = overview;

  return (
    <div className="space-y-5">
      {/* Table health KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Included sheets</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {kpis.active_table_count} of {kpis.total_table_count}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Total rows</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {kpis.total_rows.toLocaleString()}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Missing values</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {kpis.missing_cells.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500">{kpis.missing_pct}% of cells</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Exact duplicate rows</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {kpis.duplicate_rows.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Sheet Breakdown Table */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-3">
          <h3 className="text-sm font-semibold text-slate-900">Sheets in this file</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <th className="py-2.5 pr-4 pl-4 font-medium">Sheet / Table</th>
                <th className="py-2.5 pr-4 text-right font-medium">Rows</th>
                <th className="py-2.5 pr-4 text-right font-medium">Columns</th>
                <th className="py-2.5 pr-4 text-right font-medium">Missing</th>
                <th className="py-2.5 pr-4 text-right font-medium">Duplicates</th>
                <th className="py-2.5 pr-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {overview.table_summaries.map((t) => (
                <tr key={t.table}>
                  <td className="py-2.5 pr-4 pl-4 font-medium text-slate-900">{t.table}</td>
                  <td className="py-2.5 pr-4 text-right tabular-nums text-slate-700">
                    {t.row_count.toLocaleString()}
                  </td>
                  <td className="py-2.5 pr-4 text-right tabular-nums text-slate-700">
                    {t.column_count}
                  </td>
                  <td className="py-2.5 pr-4 text-right tabular-nums text-slate-700">
                    {t.missing_cells.toLocaleString()} ({t.missing_pct}%)
                  </td>
                  <td className="py-2.5 pr-4 text-right tabular-nums text-slate-700">
                    {t.duplicate_rows.toLocaleString()}
                  </td>
                  <td className="py-2.5 pr-4">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        t.excluded_rollup
                          ? "bg-slate-100 text-slate-600"
                          : "bg-indigo-50 text-indigo-700"
                      }`}
                    >
                      {t.excluded_rollup ? "Summary sheet not counted twice" : "Included"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Missing Columns */}
      {overview.missing_columns.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Columns with missing values</h3>
          <p className="mb-3 text-xs text-slate-500">
            Blank cells counted after cleaning
          </p>
          <HorizontalCountChart
            data={overview.missing_columns.slice(0, 10).map((m) => ({
              label: `${m.table} — ${m.column}`,
              value: m.missing_count,
              pct: m.missing_pct,
            }))}
            primaryLabel="Missing values"
            showPct
          />
        </section>
      )}

      {/* Numeric Distributions */}
      {overview.numeric_distributions.length > 0 && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {overview.numeric_distributions.slice(0, 4).map((d) => (
            <section
              key={`${d.table}_${d.column}`}
              className="rounded-xl border border-slate-200 bg-white p-5"
            >
              <h3 className="text-sm font-semibold text-slate-900">
                {d.table} — {d.column}
              </h3>
              <p className="mb-3 text-xs text-slate-500">
                {d.count.toLocaleString()} values · Min {d.min.toLocaleString()} · Median{" "}
                {d.median.toLocaleString()} · Mean {d.mean.toLocaleString()} · Max{" "}
                {d.max.toLocaleString()}
              </p>
              <DailyBarChart
                data={d.histogram.map((b) => ({ label: b.range, value: b.count }))}
                seriesLabel="Rows"
              />
            </section>
          ))}
        </div>
      )}

      {/* Top Categories */}
      {overview.top_categories.length > 0 && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {overview.top_categories.slice(0, 6).map((cat) => (
            <section
              key={`${cat.table}_${cat.column}`}
              className="rounded-xl border border-slate-200 bg-white p-5"
            >
              <h3 className="text-sm font-semibold text-slate-900">
                {cat.table} — {cat.column}
              </h3>
              <p className="mb-3 text-xs text-slate-500">
                {cat.unique_count} distinct values
              </p>
              <HorizontalCountChart
                data={cat.values.map((v) => ({ label: v.label, value: v.count }))}
                primaryLabel="Rows"
                showPct={false}
              />
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

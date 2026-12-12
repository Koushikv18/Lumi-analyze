"use client";

import type { StoryResponse } from "@/lib/types";
import { DailyBarChart, HorizontalCountChart } from "./CleanCharts";

interface StoryDashboardProps {
  story: StoryResponse;
  onOpenColleges?: () => void;
  unreviewedCollegesCount?: number;
}

export function StoryDashboard({
  story,
  onOpenColleges,
  unreviewedCollegesCount = 0,
}: StoryDashboardProps) {
  const { totals, findings } = story;

  const statCards: Array<{ label: string; value: number }> = [];
  if (totals.people !== null) {
    statCards.push({ label: "People", value: totals.people });
  }
  if (totals.teams !== null && !totals.teams_equal_people) {
    statCards.push({ label: "Teams", value: totals.teams });
  }
  if (totals.events !== null) {
    statCards.push({ label: "Events", value: totals.events });
  }
  if (totals.colleges !== null) {
    statCards.push({ label: "Colleges", value: totals.colleges });
  }
  // Always ensure total registrations is visible if people/teams weren't all shown or as clarity card
  statCards.push({ label: "Total registrations", value: totals.registrations });

  return (
    <div className="space-y-6">
      {/* Big Totals */}
      <section aria-label="Key totals">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {statCards.map((card) => (
            <div
              key={card.label}
              className="rounded-xl border border-slate-200 bg-white px-4 py-4 shadow-xs"
            >
              <p className="text-xs font-medium text-slate-500">{card.label}</p>
              <p className="mt-1.5 text-2xl font-bold tabular-nums tracking-tight text-slate-900 sm:text-3xl">
                {card.value.toLocaleString()}
              </p>
            </div>
          ))}
        </div>

        {totals.excluded_summary_sheets.length > 0 && (
          <p className="mt-2.5 text-xs text-slate-500">
            Summary sheet not counted twice: {totals.excluded_summary_sheets.join(", ")}
          </p>
        )}
      </section>

      {/* Up to 5 Findings */}
      {findings.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
          <h3 className="text-base font-semibold text-slate-900">No summary charts to show yet</h3>
          <p className="mt-1 text-sm text-slate-500">
            Open the Data tab to inspect individual rows, columns, and statistics.
          </p>
        </div>
      ) : (
        <section aria-label="Key findings" className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {findings.map((finding, idx) => (
            <article
              key={finding.id}
              className={`rounded-xl border border-slate-200 bg-white p-5 shadow-xs ${
                idx === 0 && findings.length % 2 === 1 ? "lg:col-span-2" : ""
              }`}
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold uppercase tracking-wide text-indigo-600">
                    Finding {idx + 1} · {finding.title}
                  </span>
                  <p className="mt-1 text-base font-medium leading-snug text-slate-900">
                    {finding.sentence}
                  </p>
                </div>
                {finding.id === "colleges" && unreviewedCollegesCount > 0 && onOpenColleges && (
                  <button
                    type="button"
                    onClick={onOpenColleges}
                    className="shrink-0 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    Review {unreviewedCollegesCount} {unreviewedCollegesCount === 1 ? "spelling" : "spellings"}
                  </button>
                )}
              </div>

              {finding.chart_type === "vertical_bar" ? (
                <DailyBarChart data={finding.data} seriesLabel={finding.primary_label} />
              ) : (
                <HorizontalCountChart
                  data={finding.data}
                  primaryLabel={finding.primary_label}
                  secondaryLabel={finding.secondary_label}
                  showLegend={finding.show_legend}
                  showPct={finding.show_pct}
                />
              )}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}

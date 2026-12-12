"use client";

import { Building2, Calendar, CheckCircle2, CreditCard, Repeat, Users } from "lucide-react";

import type { EventInsightsResponse } from "@/lib/types";
import { DailyBarChart, HorizontalCountChart } from "./CleanCharts";

interface EventInsightsDashboardProps {
  insights: EventInsightsResponse;
}

export function EventInsightsDashboard({ insights }: EventInsightsDashboardProps) {
  if (!insights.is_event_dataset || insights.supported_panels.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <h2 className="text-base font-semibold text-slate-900">No event columns found</h2>
        <p className="mt-1.5 text-sm text-slate-500">
          This file does not appear to have event names, attendance, payment, or college columns. Use the Data tab to explore your tables.
        </p>
      </div>
    );
  }

  const {
    registrations_per_event,
    registrations_over_time,
    peak_periods,
    repeat_attendees,
    college_split,
    department_split,
    attendance_conversion,
    payment_conversion,
  } = insights;

  const outcomeBars: Array<{ label: string; value: number; pct: number }> = [];
  if (attendance_conversion && attendance_conversion.attended + attendance_conversion.absent > 0) {
    outcomeBars.push({
      label: "Attended",
      value: attendance_conversion.attended,
      pct: attendance_conversion.attendance_rate_pct,
    });
    outcomeBars.push({
      label: "Absent",
      value: attendance_conversion.absent,
      pct: Number((100 - attendance_conversion.attendance_rate_pct).toFixed(1)),
    });
  }
  if (payment_conversion && payment_conversion.total_records > 0) {
    outcomeBars.push({
      label: "Paid",
      value: payment_conversion.paid,
      pct: payment_conversion.conversion_rate_pct,
    });
    outcomeBars.push({
      label: "Unpaid / Pending",
      value: payment_conversion.unpaid,
      pct: Number((100 - payment_conversion.conversion_rate_pct).toFixed(1)),
    });
  }

  return (
    <div className="space-y-5">
      {/* Quick Event Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {registrations_per_event && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Users className="h-3.5 w-3.5 text-indigo-600" />
              Registrations
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {registrations_per_event.total_registrations.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500">
              across {registrations_per_event.total_events} events
            </p>
          </div>
        )}

        {repeat_attendees && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Repeat className="h-3.5 w-3.5 text-indigo-600" />
              Repeat attendees
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {repeat_attendees.repeat_attendees.toLocaleString()}
            </p>
            <p className="text-xs text-slate-500">
              {repeat_attendees.repeat_rate_pct}% of {repeat_attendees.unique_attendees.toLocaleString()} people
            </p>
          </div>
        )}

        {attendance_conversion && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <CheckCircle2 className="h-3.5 w-3.5 text-indigo-600" />
              Attendance rate
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {attendance_conversion.attendance_rate_pct}%
            </p>
            <p className="text-xs text-slate-500">
              {attendance_conversion.attended.toLocaleString()} attended /{" "}
              {(attendance_conversion.attended + attendance_conversion.absent).toLocaleString()} marked
            </p>
          </div>
        )}

        {payment_conversion && (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <CreditCard className="h-3.5 w-3.5 text-indigo-600" />
              Paid rate
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
              {payment_conversion.conversion_rate_pct}%
            </p>
            <p className="text-xs text-slate-500">
              {payment_conversion.paid.toLocaleString()} of {payment_conversion.total_records.toLocaleString()} paid
              {payment_conversion.total_revenue !== null
                ? ` · Revenue ${payment_conversion.total_revenue.toLocaleString()}`
                : ""}
            </p>
          </div>
        )}
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {registrations_per_event && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-semibold text-slate-900">Registrations by event</h3>
            <p className="mb-3 text-xs text-slate-500">
              Total sign-ups and share per event
            </p>
            <HorizontalCountChart
              data={registrations_per_event.events.map((e) => ({
                label: e.event,
                value: e.registrations,
                pct:
                  registrations_per_event.total_registrations > 0
                    ? Number(
                        (
                          (e.registrations / registrations_per_event.total_registrations) *
                          100
                        ).toFixed(1)
                      )
                    : 0,
              }))}
              primaryLabel="Registrations"
              showPct
            />
          </section>
        )}

        {registrations_over_time && peak_periods && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <Calendar className="h-4 w-4 text-indigo-600" />
                  Sign-ups over time ({registrations_over_time.granularity})
                </h3>
                <p className="text-xs text-slate-500">
                  Peak: {peak_periods.top_periods[0]?.period} (
                  {peak_periods.top_periods[0]?.count.toLocaleString()}) · Busiest weekday:{" "}
                  {peak_periods.busiest_weekday}
                </p>
              </div>
            </div>
            <DailyBarChart
              data={registrations_over_time.series.map((s) => ({
                label: s.period,
                value: s.count,
              }))}
              seriesLabel="Registrations"
            />
          </section>
        )}

        {outcomeBars.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-semibold text-slate-900">Attendance &amp; payment breakdown</h3>
            <p className="mb-3 text-xs text-slate-500">
              Counts and percentages from recorded statuses
            </p>
            <HorizontalCountChart data={outcomeBars} primaryLabel="Registrations" showPct />
          </section>
        )}

        {department_split && department_split.departments.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-semibold text-slate-900">Departments</h3>
            <p className="mb-3 text-xs text-slate-500">
              {department_split.unique_departments} departments across{" "}
              {department_split.total_tagged_rows.toLocaleString()} tagged rows
            </p>
            <HorizontalCountChart
              data={department_split.departments.slice(0, 10).map((d) => ({
                label: d.department,
                value: d.count,
                pct: d.pct,
              }))}
              primaryLabel="Registrations"
              showPct
            />
          </section>
        )}

        {college_split && college_split.top_colleges.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  <Building2 className="h-4 w-4 text-indigo-600" />
                  Top participating colleges
                </h3>
                <p className="text-xs text-slate-500">
                  {college_split.unique_colleges} organizations across{" "}
                  {college_split.total_tagged_rows.toLocaleString()} tagged registrations
                  {(college_split.unreviewed_count ?? 0) > 0
                    ? ` · ${college_split.unreviewed_count} uncertain ${
                        college_split.unreviewed_count === 1 ? "spelling needs" : "spellings need"
                      } review`
                    : ""}
                </p>
              </div>
            </div>
            <HorizontalCountChart
              data={college_split.top_colleges.slice(0, 10).map((c) => ({
                label: c.college,
                value: c.count,
                pct: c.pct,
              }))}
              primaryLabel="Registrations"
              showPct
            />
          </section>
        )}

        {insights.city_split && insights.city_split.top_cities.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-slate-900">Top participating cities</h3>
              <p className="text-xs text-slate-500">
                {insights.city_split.unique_cities} cities across{" "}
                {insights.city_split.total_tagged_rows.toLocaleString()} tagged registrations
                {(insights.city_split.unreviewed_count ?? 0) > 0
                  ? ` · ${insights.city_split.unreviewed_count} uncertain ${
                      insights.city_split.unreviewed_count === 1 ? "spelling needs" : "spellings need"
                    } review`
                  : ""}
              </p>
            </div>
            <HorizontalCountChart
              data={insights.city_split.top_cities.slice(0, 10).map((c) => ({
                label: c.city,
                value: c.count,
                pct: c.pct,
              }))}
              primaryLabel="Registrations"
              showPct
            />
          </section>
        )}
      </div>

      {/* Repeat Attendees Table */}
      {repeat_attendees && repeat_attendees.top_repeat_attendees.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            Participants in multiple events (masked for privacy)
          </h3>
          <p className="mb-3 text-xs text-slate-500">
            Matched by {repeat_attendees.matched_by === "student_id" ? "student ID" : repeat_attendees.matched_by}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-4 font-medium">Participant</th>
                  <th className="py-2 pr-4 font-medium">Events joined</th>
                  <th className="py-2 font-medium">Event list</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {repeat_attendees.top_repeat_attendees.map((r, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-4 font-mono text-slate-700">{r.masked_id}</td>
                    <td className="py-2 pr-4 font-semibold tabular-nums text-slate-900">
                      {r.event_count}
                    </td>
                    <td className="py-2 text-slate-600">{r.events.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

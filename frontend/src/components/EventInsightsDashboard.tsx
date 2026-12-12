"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Award, Building2, CalendarClock, CheckCircle2, CreditCard, Repeat, Users } from "lucide-react";
import { CollegeAliasManager } from "@/components/CollegeAliasManager";
import type { CollegeAliasResponse, EventInsightsResponse } from "@/lib/types";

const COLORS = ["#4f46e5", "#0ea5e9", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6"];

interface EventInsightsDashboardProps {
  insights: EventInsightsResponse;
  collegeAliases?: CollegeAliasResponse | null;
  isSavingAliases?: boolean;
  onConfirmAliases?: (aliases: Record<string, string>) => Promise<void>;
  onDismissAliasSuggestion?: (id: string) => Promise<void>;
  onRemoveAliasVariant?: (variant: string) => Promise<void>;
  onResetAliases?: () => Promise<void>;
}

export function EventInsightsDashboard({
  insights,
  collegeAliases,
  isSavingAliases = false,
  onConfirmAliases,
  onDismissAliasSuggestion,
  onRemoveAliasVariant,
  onResetAliases,
}: EventInsightsDashboardProps) {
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

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Event Insights</h2>
        <p className="text-xs text-slate-500">
          Panels appear automatically when matching columns exist; unsupported panels are hidden.
          {insights.excluded_rollups.length > 0 &&
            ` Rollup table(s) excluded from totals: ${insights.excluded_rollups.join(", ")}.`}
        </p>
      </div>

      {/* Top KPI summary */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {registrations_per_event && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Event Registrations</span>
              <Users className="h-4 w-4 text-indigo-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {registrations_per_event.total_registrations.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Across {registrations_per_event.total_events} events
              {registrations_per_event.total_distinct_ids > 0
                ? ` · ${registrations_per_event.total_distinct_ids.toLocaleString()} distinct IDs`
                : ""}
            </p>
          </div>
        )}

        {repeat_attendees && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Repeat Attendees</span>
              <Repeat className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {repeat_attendees.repeat_attendees.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {repeat_attendees.repeat_rate_pct}% of {repeat_attendees.unique_attendees.toLocaleString()} unique ({repeat_attendees.matched_by})
            </p>
          </div>
        )}

        {college_split && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Colleges / Institutions</span>
              <Building2 className="h-4 w-4 text-sky-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {college_split.unique_colleges.toLocaleString()}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Top: {college_split.top_colleges[0]?.college ?? "—"} ({college_split.top_colleges[0]?.pct ?? 0}%)
            </p>
          </div>
        )}

        {attendance_conversion && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Attendance Rate</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {attendance_conversion.attendance_rate_pct}%
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {attendance_conversion.attended.toLocaleString()} attended /{" "}
              {(attendance_conversion.attended + attendance_conversion.absent).toLocaleString()} marked
            </p>
          </div>
        )}

        {payment_conversion && (
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Payment Conversion</span>
              <CreditCard className="h-4 w-4 text-violet-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {payment_conversion.conversion_rate_pct}%
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {payment_conversion.paid.toLocaleString()} paid / {payment_conversion.total_records.toLocaleString()}
              {payment_conversion.total_revenue !== null
                ? ` · Revenue ${payment_conversion.total_revenue.toLocaleString()}`
                : ""}
            </p>
          </div>
        )}
      </div>

      {/* Registrations per event */}
      {registrations_per_event && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Award className="h-4 w-4 text-indigo-600" />
                Registrations per Event
              </h3>
              <p className="text-xs text-slate-500">
                Participant rows vs distinct team/registration IDs per event
              </p>
            </div>
          </div>
          <div className="h-80">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={registrations_per_event.events.slice(0, 26)}
                margin={{ bottom: 75 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="event"
                  tick={{ fontSize: 10 }}
                  angle={-38}
                  textAnchor="end"
                  interval={0}
                />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip />
                <Bar dataKey="registrations" name="Registrations" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                {registrations_per_event.total_distinct_ids > 0 && (
                  <Bar dataKey="distinct_ids" name="Distinct IDs" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Registrations over time + Peak sign-up periods (hidden when no date columns) */}
      {(registrations_over_time || peak_periods) && (
        <div className="grid gap-6 lg:grid-cols-3">
          {registrations_over_time && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs lg:col-span-2">
              <h3 className="text-sm font-semibold text-slate-900">Registrations Over Time</h3>
              <p className="mb-3 text-xs text-slate-500">
                By {registrations_over_time.granularity} ({registrations_over_time.min_date} to{" "}
                {registrations_over_time.max_date})
              </p>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={registrations_over_time.series}>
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
          )}

          {peak_periods && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <CalendarClock className="h-4 w-4 text-amber-600" />
                Peak Sign-up Periods
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Busiest weekday: <strong>{peak_periods.busiest_weekday}</strong>
              </p>
              <div className="mt-4 space-y-2.5">
                {peak_periods.top_periods.map((p, idx) => (
                  <div
                    key={p.period}
                    className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-slate-800">
                      #{idx + 1} · {p.period}
                    </span>
                    <span className="rounded bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700">
                      {p.count.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Repeat Attendees */}
      {repeat_attendees && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="text-sm font-semibold text-slate-900">
              Multi-Event Participation Distribution
            </h3>
            <p className="mb-3 text-xs text-slate-500">
              Unique attendees grouped by number of events joined (matched by{" "}
              {repeat_attendees.matched_by})
            </p>
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={repeat_attendees.event_count_distribution}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis
                    dataKey="events_attended"
                    tick={{ fontSize: 11 }}
                    tickFormatter={(v) => `${v} event${v === 1 ? "" : "s"}`}
                  />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="attendee_count" name="Attendees" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="text-sm font-semibold text-slate-900">
              Top Repeat Attendees (Masked)
            </h3>
            <p className="mb-3 text-xs text-slate-500">
              Personal identifiers are masked by default. Max events attended:{" "}
              {repeat_attendees.max_events_attended}.
            </p>
            <div className="max-h-60 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Attendee</th>
                    <th className="py-2 pr-3">Events</th>
                    <th className="py-2">Joined</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {repeat_attendees.top_repeat_attendees.map((row) => (
                    <tr key={row.masked_id}>
                      <td className="py-2 pr-3 font-mono text-slate-800">{row.masked_id}</td>
                      <td className="py-2 pr-3 font-semibold text-indigo-700">{row.event_count}</td>
                      <td className="py-2 text-slate-600">{row.events.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* College & Department Split */}
      {(college_split || department_split) && (
        <div className="grid gap-6 lg:grid-cols-2">
          {college_split && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-slate-900">College / Institution Split</h3>
              <p className="mb-3 text-xs text-slate-500">
                Top institutions across {college_split.unique_colleges.toLocaleString()} unique values
              </p>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={college_split.top_colleges}
                    layout="vertical"
                    margin={{ left: 20, right: 16 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" tick={{ fontSize: 11 }} />
                    <YAxis
                      dataKey="college"
                      type="category"
                      width={160}
                      tick={{ fontSize: 10 }}
                      tickFormatter={(v: string) => (v.length > 24 ? `${v.slice(0, 23)}…` : v)}
                    />
                    <Tooltip />
                    <Bar dataKey="count" fill="#0ea5e9" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {department_split && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-slate-900">Department Split</h3>
              <p className="mb-3 text-xs text-slate-500">
                Across {department_split.unique_departments.toLocaleString()} departments
              </p>
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={department_split.departments}
                    layout="vertical"
                    margin={{ left: 20, right: 16 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis type="number" tick={{ fontSize: 11 }} />
                    <YAxis dataKey="department" type="category" width={130} tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}

      {college_split &&
        collegeAliases?.has_college_column &&
        onConfirmAliases &&
        onDismissAliasSuggestion &&
        onRemoveAliasVariant &&
        onResetAliases && (
          <CollegeAliasManager
            aliasData={collegeAliases}
            isSaving={isSavingAliases}
            onConfirmMerge={onConfirmAliases}
            onDismissSuggestion={onDismissAliasSuggestion}
            onRemoveVariant={onRemoveAliasVariant}
            onReset={onResetAliases}
          />
        )}

      {/* Attendance & Payment Split Charts */}
      {(attendance_conversion || payment_conversion) && (
        <div className="grid gap-6 lg:grid-cols-2">
          {attendance_conversion && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-slate-900">Attendance Conversion</h3>
              <p className="mb-3 text-xs text-slate-500">
                {attendance_conversion.attendance_rate_pct}% attendance rate
              </p>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={[
                        { name: "Attended", value: attendance_conversion.attended },
                        { name: "Absent", value: attendance_conversion.absent },
                      ]}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={80}
                      label
                    >
                      {[0, 1].map((idx) => (
                        <Cell key={idx} fill={COLORS[idx + 2]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}

          {payment_conversion && (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-slate-900">Payment Conversion</h3>
              <p className="mb-3 text-xs text-slate-500">
                {payment_conversion.conversion_rate_pct}% paid conversion
              </p>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={[
                        { name: "Paid", value: payment_conversion.paid },
                        { name: "Unpaid / Pending", value: payment_conversion.unpaid },
                      ]}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      outerRadius={80}
                      label
                    >
                      {[0, 1].map((idx) => (
                        <Cell key={idx} fill={COLORS[idx]} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

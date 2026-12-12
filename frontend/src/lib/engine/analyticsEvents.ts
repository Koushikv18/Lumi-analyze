/**
 * Adaptive event insights engine: computes event metrics ONLY when matching
 * semantic columns exist, hiding unsupported panels cleanly for general datasets.
 */

import type { ColumnSchema, EventInsightsResponse, SchemaResponse } from "../types";
import { extractCityData, resolveCities } from "./cityResolver";
import { extractCollegeAndUsnData, normalizeOrgName, resolveOrganizations } from "./orgResolver";
import { maskEmail, maskPhone, maskStudentId } from "./security";
import type { DataTable } from "./types";
import { formatIsoDateOnly, formatMonthPeriod, parseDateValue, toFloat } from "./utils";

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const ATTENDED_VALS = new Set([
  "yes",
  "y",
  "true",
  "1",
  "present",
  "attended",
  "checked in",
  "checked-in",
  "check-in",
  "completed",
  "p",
]);

const ABSENT_VALS = new Set([
  "no",
  "n",
  "false",
  "0",
  "absent",
  "no show",
  "no-show",
  "missed",
  "not attended",
  "a",
]);

const PAID_VALS = new Set([
  "paid",
  "yes",
  "y",
  "true",
  "1",
  "success",
  "completed",
  "complete",
  "done",
  "verified",
  "confirmed",
  "settled",
]);

const UNPAID_VALS = new Set([
  "unpaid",
  "pending",
  "no",
  "n",
  "false",
  "0",
  "failed",
  "due",
  "not paid",
  "incomplete",
  "cancelled",
  "canceled",
]);

function findCol(cols: ColumnSchema[], predicate: (c: ColumnSchema) => boolean): ColumnSchema | undefined {
  return cols.find(predicate);
}

export function computeEventInsights(
  tables: Record<string, DataTable>,
  metas: Array<DataTable["meta"]>,
  schema: SchemaResponse,
  aliasesYaml?: string | null,
  includeRollups = false,
  cityAliasesYaml?: string | null
): EventInsightsResponse {
  const excludedSet = new Set(
    includeRollups
      ? []
      : (schema.rollup_tables ?? []).filter((r) => r.exclude_from_totals).map((r) => r.table)
  );
  const activeMetas = metas.filter((m) => !excludedSet.has(m.name));
  const activeNames = activeMetas.map((m) => m.name);

  // Detect event signals across active tables
  let hasEventNameCol = false;
  let eventSemanticSignals = 0;
  for (const name of activeNames) {
    for (const c of schema.tables[name] ?? []) {
      if (c.semantic_role === "event_name") hasEventNameCol = true;
      if (
        c.semantic_role &&
        [
          "event_name",
          "college",
          "department",
          "attendance_status",
          "payment_status",
          "student_id",
        ].includes(c.semantic_role)
      ) {
        eventSemanticSignals++;
      }
    }
  }

  // Only activate event insight pack if dataset shows clear event/campus signals
  const looksMultiEventWorkbook =
    activeMetas.length >= 2 &&
    activeNames.some((n) => {
      const cols = schema.tables[n] ?? [];
      return cols.some(
        (c) =>
          c.semantic_role === "college" ||
          c.semantic_role === "student_id" ||
          c.semantic_role === "attendance_status" ||
          c.semantic_role === "payment_status"
      );
    });

  if (!hasEventNameCol && eventSemanticSignals < 2 && !looksMultiEventWorkbook) {
    return {
      is_event_dataset: false,
      supported_panels: [],
      excluded_rollups: Array.from(excludedSet).sort(),
      registrations_per_event: null,
      registrations_over_time: null,
      peak_periods: null,
      repeat_attendees: null,
      college_split: null,
      department_split: null,
      attendance_conversion: null,
      payment_conversion: null,
    };
  }

  // 1. Registrations per event
  let registrationsPerEvent: EventInsightsResponse["registrations_per_event"] = null;
  const eventAgg = new Map<string, { regs: number; ids: Set<string> }>();
  let usedExplicitEventCol = false;

  for (const name of activeNames) {
    const dt = tables[name];
    const cols = schema.tables[name] ?? [];
    const evCol = findCol(cols, (c) => c.semantic_role === "event_name");
    if (!evCol || !dt) continue;
    usedExplicitEventCol = true;

    const idCol =
      findCol(cols, (c) => c.pii_subtype === "email") ??
      findCol(cols, (c) => c.semantic_role === "student_id") ??
      findCol(cols, (c) => c.type === "id");

    for (const row of dt.rows) {
      const rawEv = row[evCol.column];
      if (rawEv === null || rawEv === undefined) continue;
      const evLabel = String(rawEv).trim();
      if (!evLabel) continue;
      const entry = eventAgg.get(evLabel) ?? { regs: 0, ids: new Set<string>() };
      entry.regs++;
      if (idCol) {
        const rid = row[idCol.column];
        if (rid !== null && rid !== undefined && String(rid).trim() !== "") {
          entry.ids.add(String(rid).trim().toLowerCase());
        }
      }
      eventAgg.set(evLabel, entry);
    }
  }

  if (!usedExplicitEventCol && activeMetas.length >= 2) {
    for (const meta of activeMetas) {
      const dt = tables[meta.name];
      const cols = schema.tables[meta.name] ?? [];
      if (!dt || dt.rows.length === 0) continue;
      const idCol =
        findCol(cols, (c) => c.pii_subtype === "email") ??
        findCol(cols, (c) => c.semantic_role === "student_id") ??
        findCol(cols, (c) => c.type === "id");
      const ids = new Set<string>();
      if (idCol) {
        for (const row of dt.rows) {
          const rid = row[idCol.column];
          if (rid !== null && rid !== undefined && String(rid).trim() !== "") {
            ids.add(String(rid).trim().toLowerCase());
          }
        }
      }
      eventAgg.set(meta.name, { regs: dt.rows.length, ids });
    }
  }

  if (eventAgg.size > 0) {
    const eventsList = Array.from(eventAgg.entries())
      .map(([event, v]) => ({
        event,
        registrations: v.regs,
        distinct_ids: v.ids.size,
      }))
      .sort((a, b) => b.registrations - a.registrations || a.event.localeCompare(b.event));
    const allIds = new Set<string>();
    for (const v of eventAgg.values()) {
      for (const id of v.ids) allIds.add(id);
    }
    registrationsPerEvent = {
      total_events: eventsList.length,
      total_registrations: eventsList.reduce((acc, e) => acc + e.registrations, 0),
      total_distinct_ids: allIds.size,
      events: eventsList,
    };
  }

  // 2. Registrations over time + Peak periods
  const allDates: Date[] = [];
  for (const name of activeNames) {
    const dt = tables[name];
    const cols = schema.tables[name] ?? [];
    if (!dt) continue;
    const dateCol =
      findCol(cols, (c) => c.semantic_role === "registration_date") ??
      findCol(cols, (c) => c.type === "date");
    if (!dateCol) continue;

    for (const row of dt.rows) {
      const d = parseDateValue(row[dateCol.column], Boolean(dt.meta.dayfirst));
      if (d) allDates.push(d);
    }
  }

  let registrationsOverTime: EventInsightsResponse["registrations_over_time"] = null;
  let peakPeriods: EventInsightsResponse["peak_periods"] = null;
  if (allDates.length >= 2) {
    allDates.sort((a, b) => a.getTime() - b.getTime());
    const minD = allDates[0];
    const maxD = allDates[allDates.length - 1];
    const spanDays = (maxD.getTime() - minD.getTime()) / (1000 * 60 * 60 * 24);
    const granularity = spanDays > 60 ? "month" : "day";

    const periodCounts = new Map<string, number>();
    const weekdayCounts = new Map<string, number>();
    for (const d of allDates) {
      const p = granularity === "month" ? formatMonthPeriod(d) : formatIsoDateOnly(d);
      periodCounts.set(p, (periodCounts.get(p) ?? 0) + 1);
      const wd = WEEKDAY_NAMES[d.getUTCDay()];
      weekdayCounts.set(wd, (weekdayCounts.get(wd) ?? 0) + 1);
    }

    const series = Array.from(periodCounts.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([period, count]) => ({ period, count }));

    registrationsOverTime = {
      granularity,
      total_dated_registrations: allDates.length,
      min_date: formatIsoDateOnly(minD),
      max_date: formatIsoDateOnly(maxD),
      series,
    };

    const topPeriods = [...series].sort((a, b) => b.count - a.count).slice(0, 5);
    const busiestWeekday =
      Array.from(weekdayCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "Unknown";

    peakPeriods = {
      granularity,
      top_periods: topPeriods,
      busiest_weekday: busiestWeekday,
    };
  }

  // 3. Repeat attendees (by email, then student_id, then phone)
  let repeatAttendees: EventInsightsResponse["repeat_attendees"] = null;
  const strategies: Array<{
    label: string;
    matcher: (c: ColumnSchema) => boolean;
    masker: (s: string) => string;
  }> = [
    { label: "email", matcher: (c) => c.pii_subtype === "email", masker: maskEmail },
    { label: "student_id", matcher: (c) => c.semantic_role === "student_id", masker: maskStudentId },
    { label: "phone", matcher: (c) => c.pii_subtype === "phone", masker: maskPhone },
  ];

  for (const strat of strategies) {
    const attendeeEvents = new Map<string, { rawSample: string; events: Set<string> }>();
    let matchedRows = 0;

    for (const name of activeNames) {
      const dt = tables[name];
      const cols = schema.tables[name] ?? [];
      if (!dt) continue;
      const idCol = findCol(cols, strat.matcher);
      if (!idCol) continue;
      const evCol = findCol(cols, (c) => c.semantic_role === "event_name");

      for (const row of dt.rows) {
        const raw = row[idCol.column];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim();
        if (!s) continue;
        matchedRows++;
        const normId = strat.label === "phone" ? s.replace(/\D/g, "").slice(-10) : s.toLowerCase();
        if (!normId) continue;

        const evLabel =
          evCol && row[evCol.column] !== null && String(row[evCol.column]).trim() !== ""
            ? String(row[evCol.column]).trim()
            : name;

        const entry = attendeeEvents.get(normId) ?? { rawSample: s, events: new Set<string>() };
        entry.events.add(evLabel);
        attendeeEvents.set(normId, entry);
      }
    }

    if (matchedRows > 0 && attendeeEvents.size > 0) {
      const uniqueCount = attendeeEvents.size;
      const distMap = new Map<number, number>();
      const repeatList: Array<{ masked_id: string; event_count: number; events: string[] }> = [];

      for (const info of attendeeEvents.values()) {
        const ec = info.events.size;
        distMap.set(ec, (distMap.get(ec) ?? 0) + 1);
        if (ec >= 2) {
          repeatList.push({
            masked_id: strat.masker(info.rawSample),
            event_count: ec,
            events: Array.from(info.events).sort(),
          });
        }
      }

      repeatList.sort((a, b) => b.event_count - a.event_count);
      const repeatCount = repeatList.length;
      const maxEvents = Math.max(...Array.from(distMap.keys()), 1);

      repeatAttendees = {
        matched_by: strat.label,
        unique_attendees: uniqueCount,
        repeat_attendees: repeatCount,
        repeat_rate_pct: Number(((repeatCount / uniqueCount) * 100).toFixed(2)),
        max_events_attended: maxEvents,
        event_count_distribution: Array.from(distMap.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([events_attended, attendee_count]) => ({ events_attended, attendee_count })),
        top_repeat_attendees: repeatList.slice(0, 10),
      };
      break;
    }
  }

  // 4. College split via 5-stage org resolver
  let collegeSplit: EventInsightsResponse["college_split"] = null;
  const { counts: collegeRawCounts, usnsByVal } = extractCollegeAndUsnData(
    tables,
    schema,
    activeNames
  );
  if (collegeRawCounts.size > 0) {
    const resolved = resolveOrganizations(collegeRawCounts, usnsByVal, aliasesYaml);
    const totalTagged = resolved.canonical_counts.reduce((acc, c) => acc + c.count, 0);
    if (totalTagged > 0) {
      collegeSplit = {
        unique_colleges: resolved.canonical_counts.length,
        total_tagged_rows: totalTagged,
        unreviewed_count: resolved.summary.unreviewed_count,
        auto_merged_variants: resolved.summary.auto_merged_variants,
        top_colleges: resolved.canonical_counts.slice(0, 12).map((c) => ({
          college: c.canonical,
          count: c.count,
          pct: Number(((c.count / totalTagged) * 100).toFixed(1)),
        })),
      };
    }
  }

  // 5. Department split
  let departmentSplit: EventInsightsResponse["department_split"] = null;
  const deptCounts = new Map<string, { label: string; count: number }>();
  for (const name of activeNames) {
    const dt = tables[name];
    const cols = schema.tables[name] ?? [];
    if (!dt) continue;
    for (const c of cols) {
      if (c.semantic_role !== "department") continue;
      for (const row of dt.rows) {
        const raw = row[c.column];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim();
        if (!s || normalizeOrgName(s).isInvalid) continue;
        const key = s.toUpperCase();
        const prev = deptCounts.get(key);
        if (prev) prev.count++;
        else deptCounts.set(key, { label: s, count: 1 });
      }
    }
  }
  if (deptCounts.size > 0) {
    const totalDept = Array.from(deptCounts.values()).reduce((acc, d) => acc + d.count, 0);
    departmentSplit = {
      unique_departments: deptCounts.size,
      total_tagged_rows: totalDept,
      departments: Array.from(deptCounts.values())
        .sort((a, b) => b.count - a.count)
        .slice(0, 12)
        .map((d) => ({
          department: d.label,
          count: d.count,
          pct: Number(((d.count / totalDept) * 100).toFixed(1)),
        })),
    };
  }

  // 6. Attendance conversion
  let attendanceConversion: EventInsightsResponse["attendance_conversion"] = null;
  let attended = 0;
  let absent = 0;
  let otherAtt = 0;
  for (const name of activeNames) {
    const dt = tables[name];
    const cols = schema.tables[name] ?? [];
    if (!dt) continue;
    for (const c of cols) {
      if (c.semantic_role !== "attendance_status") continue;
      for (const row of dt.rows) {
        const raw = row[c.column];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim().toLowerCase();
        if (!s) continue;
        if (ATTENDED_VALS.has(s)) attended++;
        else if (ABSENT_VALS.has(s)) absent++;
        else otherAtt++;
      }
    }
  }
  const markedAtt = attended + absent;
  if (markedAtt > 0) {
    attendanceConversion = {
      attended,
      absent,
      other: otherAtt,
      total_marked: markedAtt + otherAtt,
      attendance_rate_pct: Number(((attended / markedAtt) * 100).toFixed(1)),
    };
  }

  // 7. Payment conversion
  let paymentConversion: EventInsightsResponse["payment_conversion"] = null;
  let paid = 0;
  let unpaid = 0;
  let revenueSum = 0;
  let hasFeeCol = false;
  for (const name of activeNames) {
    const dt = tables[name];
    const cols = schema.tables[name] ?? [];
    if (!dt) continue;
    const payCol = findCol(cols, (c) => c.semantic_role === "payment_status");
    const feeCol = findCol(cols, (c) => c.semantic_role === "fee_amount");
    if (feeCol) hasFeeCol = true;

    for (const row of dt.rows) {
      let rowIsPaid = false;
      if (payCol) {
        const raw = row[payCol.column];
        if (raw !== null && raw !== undefined) {
          const s = String(raw).trim().toLowerCase();
          if (PAID_VALS.has(s)) {
            paid++;
            rowIsPaid = true;
          } else if (UNPAID_VALS.has(s)) {
            unpaid++;
          }
        }
      }
      if (feeCol) {
        const num = toFloat(row[feeCol.column]);
        if (num !== null && num > 0) {
          revenueSum += num;
        }
      }
    }
  }
  const totalPay = paid + unpaid;
  if (totalPay > 0) {
    paymentConversion = {
      paid,
      unpaid,
      total_records: totalPay,
      conversion_rate_pct: Number(((paid / totalPay) * 100).toFixed(1)),
      total_revenue: hasFeeCol ? Number(revenueSum.toFixed(2)) : null,
    };
  }

  // 8. City split via city resolver (when city column exists)
  let citySplit: EventInsightsResponse["city_split"] = null;
  const cityRawCounts = extractCityData(tables, schema, activeNames);
  if (cityRawCounts.size > 0) {
    const resolvedCities = resolveCities(cityRawCounts, cityAliasesYaml);
    const totalTaggedCities = resolvedCities.canonical_counts.reduce((a, b) => a + b.count, 0);
    if (totalTaggedCities > 0) {
      citySplit = {
        unique_cities: resolvedCities.canonical_counts.length,
        total_tagged_rows: totalTaggedCities,
        unreviewed_count: resolvedCities.summary.unreviewed_count,
        top_cities: resolvedCities.canonical_counts.slice(0, 12).map((c) => ({
          city: c.canonical,
          count: c.count,
          pct: Number(((c.count / totalTaggedCities) * 100).toFixed(1)),
        })),
      };
    }
  }

  const supportedPanels: string[] = [];
  if (registrationsPerEvent) supportedPanels.push("registrations_per_event");
  if (registrationsOverTime) supportedPanels.push("registrations_over_time");
  if (peakPeriods) supportedPanels.push("peak_periods");
  if (repeatAttendees) supportedPanels.push("repeat_attendees");
  if (collegeSplit) supportedPanels.push("college_split");
  if (citySplit) supportedPanels.push("city_split");
  if (departmentSplit) supportedPanels.push("department_split");
  if (attendanceConversion) supportedPanels.push("attendance_conversion");
  if (paymentConversion) supportedPanels.push("payment_conversion");

  return {
    is_event_dataset: supportedPanels.length > 0,
    supported_panels: supportedPanels,
    excluded_rollups: Array.from(excludedSet).sort(),
    registrations_per_event: registrationsPerEvent,
    registrations_over_time: registrationsOverTime,
    peak_periods: peakPeriods,
    repeat_attendees: repeatAttendees,
    college_split: collegeSplit,
    city_split: citySplit,
    department_split: departmentSplit,
    attendance_conversion: attendanceConversion,
    payment_conversion: paymentConversion,
  };
}

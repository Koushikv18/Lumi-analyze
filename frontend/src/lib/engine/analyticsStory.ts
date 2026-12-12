/**
 * Organizer-first Story engine: computes plain-language totals (people, teams,
 * events, colleges) and up to 5 strictly data-backed findings, each paired with one chart.
 */

import type {
  ColumnSchema,
  EventInsightsResponse,
  OverviewResponse,
  SchemaResponse,
  StoryChartDatum,
  StoryFinding,
  StoryResponse,
} from "../types";
import type { DataTable } from "./types";

function findCol(cols: ColumnSchema[], pred: (c: ColumnSchema) => boolean): ColumnSchema | undefined {
  return cols.find(pred);
}

function countDistinctPeople(
  tables: Record<string, DataTable>,
  schema: SchemaResponse,
  activeTables: string[]
): number | null {
  const strategies: Array<(c: ColumnSchema) => boolean> = [
    (c) => c.pii_subtype === "email",
    (c) => c.semantic_role === "student_id",
    (c) => c.pii_subtype === "phone",
    (c) => c.pii_subtype === "name",
  ];

  for (const matcher of strategies) {
    const ids = new Set<string>();
    let foundCol = false;
    for (const tname of activeTables) {
      const dt = tables[tname];
      const cols = schema.tables[tname] ?? [];
      const col = findCol(cols, matcher);
      if (!dt || !col) continue;
      foundCol = true;
      for (const row of dt.rows) {
        const raw = row[col.column];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim().toLowerCase();
        if (s) ids.add(s);
      }
    }
    if (foundCol) return ids.size;
  }
  return null;
}

function countDistinctTeams(
  tables: Record<string, DataTable>,
  schema: SchemaResponse,
  activeTables: string[]
): { totalTeams: number | null; teamsPerEvent: Map<string, number> } {
  const allTeams = new Set<string>();
  const teamsByEvent = new Map<string, Set<string>>();
  let hasTeamCol = false;

  for (const tname of activeTables) {
    const dt = tables[tname];
    const cols = schema.tables[tname] ?? [];
    const teamCol = findCol(cols, (c) => c.semantic_role === "team_id");
    if (!dt || !teamCol) continue;
    hasTeamCol = true;
    const evCol = findCol(cols, (c) => c.semantic_role === "event_name");

    for (const row of dt.rows) {
      const raw = row[teamCol.column];
      if (raw === null || raw === undefined) continue;
      const tid = String(raw).trim();
      if (!tid) continue;
      const scopedTid = `${tname}::${tid.toLowerCase()}`;
      allTeams.add(scopedTid);

      const evLabel =
        evCol && row[evCol.column] !== null && String(row[evCol.column]).trim() !== ""
          ? String(row[evCol.column]).trim()
          : tname;
      const evSet = teamsByEvent.get(evLabel) ?? new Set<string>();
      evSet.add(scopedTid);
      teamsByEvent.set(evLabel, evSet);
    }
  }

  const teamsPerEvent = new Map<string, number>();
  for (const [ev, s] of teamsByEvent.entries()) {
    teamsPerEvent.set(ev, s.size);
  }
  return { totalTeams: hasTeamCol ? allTeams.size : null, teamsPerEvent };
}

export function buildStorySummary(
  tables: Record<string, DataTable>,
  metas: Array<DataTable["meta"]>,
  schema: SchemaResponse,
  overview: OverviewResponse,
  events: EventInsightsResponse,
  includeRollups = false
): StoryResponse {
  const excludedSet = new Set(
    includeRollups
      ? []
      : (schema.rollup_tables ?? []).filter((r) => r.exclude_from_totals).map((r) => r.table)
  );
  const activeNames = metas.filter((m) => !excludedSet.has(m.name)).map((m) => m.name);

  const registrations = overview.kpis.total_rows;
  const people = countDistinctPeople(tables, schema, activeNames);
  const { totalTeams, teamsPerEvent } = countDistinctTeams(tables, schema, activeNames);
  const teamsEqualPeople =
    totalTeams !== null && people !== null && totalTeams === people;
  const eventCount = events.registrations_per_event?.total_events ?? null;
  const collegeCount = events.college_split?.unique_colleges ?? null;

  const findings: StoryFinding[] = [];

  // Finding 1: Events (plus Teams vs Participants when teams != participants)
  if (events.registrations_per_event && events.registrations_per_event.events.length > 0) {
    const rpe = events.registrations_per_event;
    const topEv = rpe.events[0];
    const topPct =
      rpe.total_registrations > 0
        ? Math.round((topEv.registrations / rpe.total_registrations) * 100)
        : 0;

    const showTeamsSeries =
      !teamsEqualPeople &&
      rpe.events.some((e) => {
        const tc = teamsPerEvent.get(e.event);
        return tc !== undefined && tc !== e.registrations;
      });

    const data: StoryChartDatum[] = rpe.events.slice(0, 8).map((e) => ({
      label: e.event,
      value: e.registrations,
      pct:
        rpe.total_registrations > 0
          ? Number(((e.registrations / rpe.total_registrations) * 100).toFixed(1))
          : 0,
      ...(showTeamsSeries ? { secondary_value: teamsPerEvent.get(e.event) ?? 0 } : {}),
    }));

    const teamPhrase =
      showTeamsSeries && totalTeams !== null
        ? ` Across all events, there were ${totalTeams.toLocaleString()} distinct teams or registrations.`
        : "";

    findings.push({
      id: "events",
      title: "Registrations by event",
      sentence: `${topEv.event} drew the most sign-ups (${topEv.registrations.toLocaleString()} of ${rpe.total_registrations.toLocaleString()}, ${topPct}%) across ${rpe.total_events} events.${teamPhrase}`,
      chart_type: showTeamsSeries ? "grouped_bar" : "horizontal_bar",
      primary_label: "Participants",
      secondary_label: showTeamsSeries ? "Teams" : null,
      show_legend: showTeamsSeries,
      show_pct: true,
      data,
    });
  }

  // Finding 2: Sign-up Timeline (vertical bars, no smoothed lines)
  if (events.registrations_over_time && events.peak_periods && events.registrations_over_time.series.length > 1) {
    const rot = events.registrations_over_time;
    const peak = events.peak_periods.top_periods[0];
    const weekday = events.peak_periods.busiest_weekday;
    findings.push({
      id: "timeline",
      title: rot.granularity === "month" ? "Monthly sign-ups" : "Daily sign-ups",
      sentence: `Sign-ups peaked on ${peak.period} with ${peak.count.toLocaleString()} registrations; ${weekday} was the busiest day of the week.`,
      chart_type: "vertical_bar",
      primary_label: "Registrations",
      show_legend: false,
      data: rot.series.slice(-24).map((p) => ({ label: p.period, value: p.count })),
    });
  } else if (overview.time_trends.length > 0 && overview.time_trends[0].series.length > 1) {
    const tt = overview.time_trends[0];
    const peak = [...tt.series].sort((a, b) => b.count - a.count)[0];
    findings.push({
      id: "timeline",
      title: `${tt.column} over time`,
      sentence: `${tt.table} spans ${tt.min_date} to ${tt.max_date}, with the highest volume on ${peak.period} (${peak.count.toLocaleString()} rows).`,
      chart_type: "vertical_bar",
      primary_label: "Rows",
      show_legend: false,
      data: tt.series.slice(-24).map((p) => ({ label: p.period, value: p.count })),
    });
  }

  // Finding 3: Attendance & Payment Conversion (horizontal labelled bars, no pie charts)
  const att = events.attendance_conversion;
  const pay = events.payment_conversion;
  if (att || pay) {
    const bars: StoryChartDatum[] = [];
    const clauses: string[] = [];
    if (att && att.attended + att.absent > 0) {
      const marked = att.attended + att.absent;
      bars.push({
        label: "Attended",
        value: att.attended,
        pct: att.attendance_rate_pct,
      });
      bars.push({
        label: "Absent",
        value: att.absent,
        pct: Number((100 - att.attendance_rate_pct).toFixed(1)),
      });
      clauses.push(
        `${att.attendance_rate_pct}% attended (${att.attended.toLocaleString()} of ${marked.toLocaleString()} marked)`
      );
    }
    if (pay && pay.total_records > 0) {
      bars.push({
        label: "Paid",
        value: pay.paid,
        pct: pay.conversion_rate_pct,
      });
      bars.push({
        label: "Unpaid / Pending",
        value: pay.unpaid,
        pct: Number((100 - pay.conversion_rate_pct).toFixed(1)),
      });
      clauses.push(
        `${pay.conversion_rate_pct}% paid (${pay.paid.toLocaleString()} of ${pay.total_records.toLocaleString()})`
      );
    }
    if (bars.length > 0) {
      findings.push({
        id: "outcomes",
        title: "Attendance & payment status",
        sentence: `${clauses.join(" and ")}.`,
        chart_type: "horizontal_bar",
        primary_label: "Registrations",
        show_legend: false,
        show_pct: true,
        data: bars,
      });
    }
  }

  // Finding 4: Colleges
  if (events.college_split && events.college_split.top_colleges.length > 0) {
    const cs = events.college_split;
    const topC = cs.top_colleges[0];
    const unrev = cs.unreviewed_count ?? 0;
    const reviewNote =
      unrev > 0
        ? ` ${unrev} uncertain college ${unrev === 1 ? "spelling needs" : "spellings need"} review.`
        : "";
    findings.push({
      id: "colleges",
      title: "Top participating colleges",
      sentence: `${topC.college} accounted for ${topC.count.toLocaleString()} registrations (${topC.pct}%) across ${cs.unique_colleges} organizations.${reviewNote}`,
      chart_type: "horizontal_bar",
      primary_label: "Registrations",
      show_legend: false,
      show_pct: true,
      data: cs.top_colleges.slice(0, 8).map((c) => ({
        label: c.college,
        value: c.count,
        pct: c.pct,
      })),
    });
  }

  // Finding 5: Repeat participants OR Cities OR top category breakdown
  if (events.repeat_attendees && events.repeat_attendees.repeat_attendees > 0 && findings.length < 5) {
    const rep = events.repeat_attendees;
    findings.push({
      id: "repeat",
      title: "People joining multiple events",
      sentence: `${rep.repeat_attendees.toLocaleString()} of ${rep.unique_attendees.toLocaleString()} people (${rep.repeat_rate_pct}%) registered for 2 or more events.`,
      chart_type: "horizontal_bar",
      primary_label: "People",
      show_legend: false,
      show_pct: true,
      data: rep.event_count_distribution.map((d) => ({
        label: d.events_attended === 1 ? "1 event" : `${d.events_attended} events`,
        value: d.attendee_count,
        pct: Number(((d.attendee_count / Math.max(1, rep.unique_attendees)) * 100).toFixed(1)),
      })),
    });
  }
  if (events.city_split && events.city_split.top_cities.length > 0 && findings.length < 5) {
    const cty = events.city_split;
    const topCity = cty.top_cities[0];
    const unrev = cty.unreviewed_count ?? 0;
    const reviewNote =
      unrev > 0
        ? ` ${unrev} uncertain city ${unrev === 1 ? "spelling needs" : "spellings need"} review.`
        : "";
    findings.push({
      id: "cities",
      title: "Top participating cities",
      sentence: `${topCity.city} had the most registrations (${topCity.count.toLocaleString()}, ${topCity.pct}%) across ${cty.unique_cities} cities.${reviewNote}`,
      chart_type: "horizontal_bar",
      primary_label: "Registrations",
      show_legend: false,
      show_pct: true,
      data: cty.top_cities.slice(0, 8).map((c) => ({
        label: c.city,
        value: c.count,
        pct: c.pct,
      })),
    });
  }
  if (findings.length < 5 && overview.top_categories.length > 0) {
    for (const cat of overview.top_categories) {
      if (findings.length >= 5) break;
      if (cat.column.toLowerCase().includes("college")) continue;
      if (events.city_split && cat.column.toLowerCase().includes("city")) continue;
      const topVal = cat.values[0];
      if (!topVal) continue;
      const totalShown = cat.values.reduce((a, b) => a + b.count, 0);
      findings.push({
        id: `cat_${cat.table}_${cat.column}`,
        title: `Breakdown by ${cat.column}`,
        sentence: `${topVal.label} is the most common value in ${cat.column} (${topVal.count.toLocaleString()} of ${totalShown.toLocaleString()} top rows across ${cat.unique_count} values).`,
        chart_type: "horizontal_bar",
        primary_label: "Rows",
        show_legend: false,
        show_pct: true,
        data: cat.values.slice(0, 8).map((v) => ({
          label: v.label,
          value: v.count,
          pct:
            overview.kpis.total_rows > 0
              ? Number(((v.count / overview.kpis.total_rows) * 100).toFixed(1))
              : undefined,
        })),
      });
    }
  }

  return {
    totals: {
      registrations,
      people,
      teams: totalTeams,
      teams_equal_people: teamsEqualPeople,
      events: eventCount,
      colleges: collegeCount,
      excluded_summary_sheets: overview.excluded_rollups,
    },
    findings: findings.slice(0, 5),
    is_event_dataset: events.is_event_dataset,
  };
}

import type { Sheet } from "./audit";
import { auditWorkbook } from "./audit";

export function compare(events: { name: string; sheets: Sheet[] }[]) {
  const colleges = new Set<string>(), people = new Set<string>();
  return events.map(({ name, sheets }) => {
    const { entries, totals } = auditWorkbook(sheets);
    const c = new Set(entries.flatMap((e) => e.colleges).filter(Boolean));
    const p = new Set(entries.flatMap((e) => e.keys));
    const row = { name, registrations: totals.registrations,
      returningColleges: [...c].filter((x) => colleges.has(x)).length,
      returningPeople: [...p].filter((x) => people.has(x)).length };
    c.forEach((x) => colleges.add(x));
    p.forEach((x) => people.add(x));
    return row;
  });
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
function trend(a: number[]) {
  const mx = (a.length - 1) / 2, my = mean(a);
  const slope = a.reduce((s, y, x) => s + (x - mx) * (y - my), 0) / a.reduce((s, _, x) => s + (x - mx) ** 2, 0);
  return Math.max(0, Math.round(my + slope * (a.length - mx)));
}
/** Forecast only if a linear trend beats the simple average on the held-out latest event. */
export function forecast(counts: number[]): number | null {
  if (counts.length < 4) return null;
  const past = counts.slice(0, -1), actual = counts[counts.length - 1];
  return Math.abs(trend(past) - actual) < Math.abs(mean(past) - actual) ? trend(counts) : null;
}

/** Value counts for optional columns, plus sign-ups per day when a timestamp column exists. */
export function breakdowns(sheets: Sheet[], headers: (number | null)[]) {
  const out: Record<string, Record<string, number>> = {};
  sheets.forEach((s, n) => {
    const h = headers[n];
    if (h === null) return;
    s.rows[h - 1].forEach((head, c) => {
      const label = String(head ?? "");
      const match = label.match(/department|branch|year|semester|payment|paid|attend|timestamp|registration date/i);
      if (!match) return;
      const isDate = /time|date/i.test(match[0]);
      const key = isDate ? "Sign-ups per day" : label.trim();
      s.rows.slice(h).forEach((r) => {
        let v = String(r[c] ?? "").trim();
        if (!v) return;
        if (isDate) v = v.split(/[ T]/)[0];
        out[key] ??= {};
        out[key][v] = (out[key][v] ?? 0) + 1;
      });
    });
  });
  return out;
}

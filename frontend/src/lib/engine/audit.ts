export type Sheet = { name: string; rows: unknown[][] };
const text = (v: unknown) => String(v ?? "").replace(/[ \t]+/g, " ").trim();
const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isPersonHeader = (h: string) =>
  /name|member|participant|leader|captain/i.test(h) &&
  !/team ?name|college|school|institut|event|e-?mail|phone|mobile|contact|count|no\.? of|number|size/i.test(h);
const EMPTY = /^(na|n\/a|nil|none|-+)?$/i;

export function auditWorkbook(sheets: Sheet[]) {
  const unique = new Set<string>();
  const entries: { event: string; college: string; keys: string[] }[] = [];
  const report = sheets.map(({ name, rows }) => {
    const h = rows.slice(0, 15).findIndex((r) => r.filter((c) => isPersonHeader(text(c))).length > 0 && r.filter(text).length > 1);
    const out = { sheet: name, rowsRead: rows.length, headerRow: h < 0 ? null : h + 1, header: [] as string[],
      personColumns: [] as string[], registrations: 0, teams: 0, people: 0,
      skipped: [] as { row: number; reason: string }[] };
    if (h < 0) {
      out.skipped = rows.map((_, i) => ({ row: i + 1, reason: "no header with a name column found" }));
      return out;
    }
    out.header = rows[h].map(text);
    const cols = out.header.flatMap((c, i) => (isPersonHeader(c) ? [i] : []));
    const college = out.header.findIndex((c) => /college|institut|school/i.test(c));
    const event = out.header.findIndex((c) => /^event( ?name)?$/i.test(c));
    const team = out.header.findIndex((c) => /team ?name/i.test(c));
    out.personColumns = cols.map((i) => out.header[i]);
    rows.forEach((r, i) => {
      const skip = (reason: string) => out.skipped.push({ row: i + 1, reason });
      if (i < h) return skip("title or banner above header");
      if (i === h) return;
      const cells = r.map(text);
      if (!cells.some(Boolean)) return skip("blank");
      if (cells.join("|") === out.header.join("|")) return skip("repeated header");
      if (cells.some((c) => /^(grand )?total\b/i.test(c))) return skip("total row");
      const people = cols.flatMap((c) =>
        String(r[c] ?? "").split(/[,;&\n\/+]|\band\b/i).map((p) => text(p.replace(/^\s*\d+[.)]\s*/, ""))).filter((p) => !EMPTY.test(p) && norm(p)));
      if (!people.length) return skip("no person name");
      out.registrations++;
      out.people += people.length;
      if (people.length > 1 || (team >= 0 && cells[team])) out.teams++;
      const where = college >= 0 ? norm(cells[college] ?? "") : "";
      const keys = people.map((p) => `${norm(p)}|${where}`);
      keys.forEach((k) => unique.add(k));
      entries.push({ event: (event >= 0 && cells[event]) || name, college: where.toUpperCase(), keys });
    });
    return out;
  });
  const sum = (k: "registrations" | "teams" | "people") => report.reduce((n, s) => n + s[k], 0);
  return { entries, sheets: report, totals: { registrations: sum("registrations"), teams: sum("teams"), people: sum("people"), uniquePeople: unique.size } };
}

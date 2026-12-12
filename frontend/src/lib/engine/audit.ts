export type Sheet = { name: string; rows: unknown[][] };
const text = (v: unknown) => String(v ?? "").replace(/[ \t]+/g, " ").trim();
const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isPersonHeader = (h: string) =>
  /name|member|participant|leader|captain/i.test(h) && !/(^|[ _])(id|usn)($|[ _])/i.test(h) &&
  !/team ?name|college|school|institut|event|e-?mail|phone|mobile|contact|count|no\.? of|number|size/i.test(h);
const EMPTY = /^(na|n\/a|nil|none|-+)?$/i;

export function auditWorkbook(sheets: Sheet[]) {
  const unique = new Set<string>();
  const entries: { event: string; college: string; keys: string[]; colleges: string[] }[] = [];
  const report = sheets.map(({ name, rows }) => {
    const h = rows.slice(0, 15).findIndex((r) => r.filter((c) => isPersonHeader(text(c))).length > 0 && r.filter(text).length > 1);
    const out = { sheet: name, rowsRead: rows.length, headerRow: h < 0 ? null : h + 1, header: [] as string[],
      personColumns: [] as string[], registrations: 0, teams: 0, people: 0,
      skipped: [] as { row: number; reason: string }[], declaredTotal: null as number | null };
    if (/outside|summary|roll ?up/i.test(name)) {
      out.skipped = rows.map((_, i) => ({ row: i + 1, reason: "summary sheet, repeats event sheets" }));
      return out;
    }
    if (h < 0) {
      out.skipped = rows.map((_, i) => ({ row: i + 1, reason: "no header with a name column found" }));
      return out;
    }
    out.header = rows[h].map(text);
    const banner = rows.slice(0, h).flat().map(text).join(" ").match(/\btotal\s*[=:-]\s*(\d+)/i);
    out.declaredTotal = banner ? Number(banner[1]) : null;
    const usn = out.header.findIndex((c) => /^usn$/i.test(c));
    const mail = out.header.findIndex((c) => /e-?mail/i.test(c));
    const idCol = out.header.findIndex((c) => /^(team|participant|participate)[ _]?id$/i.test(c));
    let current: (typeof entries)[number] | null = null;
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
      const alt = text(r[usn] ?? "") || text(r[mail] ?? "");
      if (!people.length && alt) people.push(alt);
      if (!people.length) return skip("no name, USN or email");
      out.people += people.length;
      const where = college >= 0 ? norm(cells[college] ?? "") : "";
      const keys = people.map((p) => (people.length === 1 && alt ? norm(alt) : `${norm(p)}|${where}`));
      keys.forEach((k) => unique.add(k));
      // A blank ID under a team block means "same team as the row above".
      if (idCol >= 0 && !cells[idCol] && current) {
        if (current.keys.length === 1) out.teams++;
        current.keys.push(...keys);
        current.colleges.push(...keys.map(() => where.toUpperCase()));
        return;
      }
      current = { event: (event >= 0 && cells[event]) || name, college: where.toUpperCase(), keys, colleges: keys.map(() => where.toUpperCase()) };
      entries.push(current);
      out.registrations++;
      if (keys.length > 1 || (team >= 0 && cells[team])) out.teams++;
    });
    return out;
  });
  const sum = (k: "registrations" | "teams" | "people") => report.reduce((n, s) => n + s[k], 0);
  return { entries, sheets: report, totals: { registrations: sum("registrations"), teams: sum("teams"), people: sum("people"), uniquePeople: unique.size } };
}

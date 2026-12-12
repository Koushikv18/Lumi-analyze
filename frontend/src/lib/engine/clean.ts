import type { Sheet } from "./audit";
export type Renames = Record<string, string>;
export const collegeKey = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().toUpperCase();

export function cleanSheets(sheets: Sheet[], headers: (number | null)[], renames: Renames) {
  const log: (string | number)[][] = [["Sheet", "Row", "Column", "Before", "After"]];
  const quality = { invalidEmails: 0, invalidPhones: 0, missingCollege: 0, duplicateRows: 0 };
  const cleaned = sheets.map((s, n) => {
    const h = headers[n];
    const rows = s.rows.map((r) => [...r]);
    if (h === null) return { name: s.name, rows };
    const head = rows[h - 1].map((c) => String(c ?? ""));
    const seen = new Set<string>();
    rows.slice(h).forEach((r, i) => {
      if (!r.some((c) => String(c ?? "").trim())) return;
      const id = r.map(collegeKey).join("|");
      if (seen.has(id)) quality.duplicateRows++;
      seen.add(id);
      head.forEach((col, c) => {
        const v = String(r[c] ?? "").trim();
        if (/college|institut|school/i.test(col)) {
          if (!v) return void quality.missingCollege++;
          const after = renames[collegeKey(v)] ?? collegeKey(v);
          if (after !== v) log.push([s.name, h + i + 1, col, v, after]);
          r[c] = after;
        } else if (v && /e-?mail/i.test(col) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) quality.invalidEmails++;
        else if (v && /phone|mobile/i.test(col) && !/^(91)?[6-9]\d{9}$/.test(v.replace(/\D/g, ""))) quality.invalidPhones++;
      });
    });
    return { name: s.name, rows };
  });
  return { sheets: cleaned, log, quality };
}

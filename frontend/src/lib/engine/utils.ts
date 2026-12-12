import type { CellValue } from "./types";

const NAN_MARKERS = new Set(["", "nan", "none", "null", "na", "n/a", "<na>", "nat"]);

export function isEmptyCell(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === "number") return Number.isNaN(val) || !Number.isFinite(val);
  if (val instanceof Date) return Number.isNaN(val.getTime());
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    return s === "" || NAN_MARKERS.has(s);
  }
  return false;
}

export function cleanCellValue(val: unknown): CellValue {
  if (val === null || val === undefined) return null;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") {
    if (Number.isNaN(val) || !Number.isFinite(val)) return null;
    return val;
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString();
  }
  const s = String(val).trim();
  if (s === "" || NAN_MARKERS.has(s.toLowerCase())) return null;
  return s;
}

export function toFloat(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === "boolean") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const s = String(val).trim();
  if (!s || NAN_MARKERS.has(s.toLowerCase())) return null;
  // Ignore values with letters except scientific notation
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null;
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

export function medianOfSorted(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const ISO_DATE_RE =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i;

const DMY_OR_MDY_RE =
  /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i;

function makeValidUtcDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0
): Date | null {
  if (year < 1900 || year > 2100) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

/**
 * Strict date parser mirroring pandas to_datetime behavior for strings/dates
 * while respecting the table's `dayfirst` flag and avoiding numeric year false positives.
 */
export function parseDateValue(val: unknown, dayfirst = false): Date | null {
  if (val === null || val === undefined || typeof val === "boolean" || typeof val === "number") {
    return null;
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val;
  }
  const s = String(val).trim();
  if (!s || NAN_MARKERS.has(s.toLowerCase())) return null;
  // Pure integers or decimals are numbers, not dates
  if (/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;

  const iso = ISO_DATE_RE.exec(s);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    const hour = iso[4] ? Number(iso[4]) : 0;
    const min = iso[5] ? Number(iso[5]) : 0;
    const sec = iso[6] ? Number(iso[6]) : 0;
    return makeValidUtcDate(year, month, day, hour, min, sec);
  }

  const slash = DMY_OR_MDY_RE.exec(s);
  if (slash) {
    const p1 = Number(slash[1]);
    const p2 = Number(slash[2]);
    let year = Number(slash[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    let hour = slash[4] ? Number(slash[4]) : 0;
    const min = slash[5] ? Number(slash[5]) : 0;
    const sec = slash[6] ? Number(slash[6]) : 0;
    const ampm = slash[7]?.toUpperCase();
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;

    if (p1 > 12 && p2 <= 12) {
      return makeValidUtcDate(year, p2, p1, hour, min, sec);
    }
    if (p2 > 12 && p1 <= 12) {
      return makeValidUtcDate(year, p1, p2, hour, min, sec);
    }
    if (dayfirst) {
      return makeValidUtcDate(year, p2, p1, hour, min, sec);
    }
    return makeValidUtcDate(year, p1, p2, hour, min, sec);
  }

  // Month name formats like "14 Mar 2026" or "March 14, 2026"
  if (/[a-zA-Z]{3}/.test(s) && /\d{4}/.test(s)) {
    const ts = Date.parse(s);
    if (!Number.isNaN(ts)) {
      const d = new Date(ts);
      const yr = d.getUTCFullYear();
      if (yr >= 1900 && yr <= 2100) return d;
    }
  }

  return null;
}

export function formatIsoDateOnly(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatMonthPeriod(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

export function makeUniqueHeaders(rawHeaders: unknown[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let idx = 0; idx < rawHeaders.length; idx++) {
    const raw = rawHeaders[idx];
    let base =
      raw === null || raw === undefined || String(raw).trim() === ""
        ? `Column ${idx + 1}`
        : String(raw).replace(/\s+/g, " ").trim();
    if (/^unnamed:\s*\d+/i.test(base)) {
      base = `Column ${idx + 1}`;
    }
    const prev = seen.get(base);
    if (prev !== undefined) {
      const nextCount = prev + 1;
      seen.set(base, nextCount);
      out.push(`${base} (${nextCount})`);
    } else {
      seen.set(base, 1);
      out.push(base);
    }
  }
  return out;
}

export function sanitizeSqlIdentifier(name: string, index: number, used: Set<string>): string {
  let clean = name.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  if (!clean) clean = `table_${index + 1}`;
  if (/^\d/.test(clean)) clean = `t_${clean}`;
  const base = clean;
  let suffix = 2;
  while (used.has(clean)) {
    clean = `${base}_${suffix}`;
    suffix++;
  }
  used.add(clean);
  return clean;
}

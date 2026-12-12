/**
 * Security validation, device memory guards, SQL identifier quoting, and PII masking.
 * Mirrors backend/app/security.py for 1:1 browser-only parity.
 */

export const ALLOWED_EXTENSIONS = new Set([
  ".csv",
  ".xlsx",
  ".json",
  ".parquet",
  ".sqlite",
  ".db",
  ".sqlite3",
]);

export const HARD_MAX_FILE_BYTES = 250 * 1024 * 1024; // 250 MB browser WASM upper limit

const EMAIL_RE = /^([^@\s]{1,2})([^@\s]*)(@[^@\s]+\.[^@\s]+)$/;
export const USN_VALUE_RE = /^[0-9][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{2,4}$/;

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

export function validateExtension(filename: string): string {
  const ext = getExtension(filename);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    const allowed = Array.from(ALLOWED_EXTENSIONS).sort().join(", ");
    throw new Error(`Unsupported file type '${ext || "none"}'. Please upload one of: ${allowed}.`);
  }
  return ext;
}

export function getDeviceSafeFileLimitBytes(): number {
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { deviceMemory?: number }) : null;
  const deviceMemGb = nav?.deviceMemory;
  if (typeof deviceMemGb === "number" && deviceMemGb > 0) {
    // Allow ~1/16th of reported device RAM (e.g. 2 GB -> 128 MB, 4 GB+ -> 250 MB)
    return Math.min(HARD_MAX_FILE_BYTES, Math.max(64 * 1024 * 1024, Math.floor((deviceMemGb * 1024 * 1024 * 1024) / 16)));
  }
  return HARD_MAX_FILE_BYTES;
}

export function validateFileSizeForDevice(sizeBytes: number): void {
  if (sizeBytes <= 0) {
    throw new Error("Uploaded file is empty (0 bytes).");
  }
  const limit = getDeviceSafeFileLimitBytes();
  if (sizeBytes > limit) {
    const limitMb = Math.round(limit / (1024 * 1024));
    const fileMb = (sizeBytes / (1024 * 1024)).toFixed(1);
    throw new Error(
      `File (${fileMb} MB) is too large for in-browser analysis on this device (safe limit: ${limitMb} MB). Try a smaller file or filter rows before loading.`
    );
  }
}

export function validateMagicBytes(bytes: Uint8Array, ext: string): void {
  if (bytes.length === 0) {
    throw new Error("Uploaded file is empty (0 bytes).");
  }
  if (ext === ".xlsx") {
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
      throw new Error("Invalid XLSX file: file signature does not match an Excel (.xlsx) workbook.");
    }
  } else if (ext === ".sqlite" || ext === ".db" || ext === ".sqlite3") {
    const sig = "SQLite format 3\0";
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 16));
    if (head !== sig) {
      throw new Error("Invalid SQLite file: missing 'SQLite format 3' header.");
    }
  } else if (ext === ".parquet") {
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 4));
    const tail = new TextDecoder("latin1").decode(bytes.slice(Math.max(0, bytes.length - 4)));
    if (head !== "PAR1" || tail !== "PAR1") {
      throw new Error("Invalid Parquet file: missing 'PAR1' magic bytes.");
    }
  } else if (ext === ".csv" || ext === ".json") {
    const limit = Math.min(8192, bytes.length);
    for (let i = 0; i < limit; i++) {
      if (bytes[i] === 0) {
        throw new Error(
          `Invalid ${ext.slice(1).toUpperCase()} file: binary NUL bytes detected. Please upload valid text.`
        );
      }
    }
  }
}

export function detectFileTypeLabel(ext: string): { kind: string; label: string } {
  const map: Record<string, { kind: string; label: string }> = {
    ".csv": { kind: "csv", label: "CSV" },
    ".xlsx": { kind: "xlsx", label: "Excel (.xlsx)" },
    ".json": { kind: "json", label: "JSON" },
    ".parquet": { kind: "parquet", label: "Apache Parquet" },
    ".sqlite": { kind: "sqlite", label: "SQLite" },
    ".db": { kind: "sqlite", label: "SQLite" },
    ".sqlite3": { kind: "sqlite", label: "SQLite" },
  };
  return map[ext] ?? { kind: "unknown", label: ext };
}

export function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function maskEmail(value: string): string {
  const s = String(value).trim();
  const m = EMAIL_RE.exec(s);
  if (!m) return "***";
  return `${m[1]}***${m[3]}`;
}

export function maskPhone(value: string): string {
  const s = String(value).trim();
  const digits = s.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `${"*".repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

export function maskName(value: string): string {
  const parts = String(value)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "***";
  return parts
    .map((p) => {
      if (p.length === 1) return "*";
      if (p.length === 2) return `${p[0]}*`;
      return `${p.slice(0, 2)}***`;
    })
    .join(" ");
}

export function maskStudentId(value: string): string {
  const s = String(value).trim().replace(/\s+/g, "");
  if (s.length <= 4) return "***";
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

const NON_PHONE_COL_TOKENS = new Set([
  "isbn",
  "ean",
  "upc",
  "gtin",
  "asin",
  "issn",
  "order",
  "invoice",
  "tracking",
  "barcode",
  "serial",
  "account",
  "sku",
  "amount",
  "price",
  "revenue",
  "total",
]);

const PHONE_HINT_TOKENS = new Set([
  "phone",
  "mobile",
  "contact",
  "tel",
  "telephone",
  "whatsapp",
  "fax",
  "cell",
]);

export function maskPersonalValue(value: unknown, columnHint = ""): unknown {
  if (value === null || value === undefined) return value;
  const s = String(value).trim();
  if (!s) return value;

  if (s.includes("@") && EMAIL_RE.test(s)) {
    return maskEmail(s);
  }
  const hint = columnHint.toLowerCase();
  if (USN_VALUE_RE.test(s) || hint.includes("usn") || hint.includes("student_id") || hint.includes("roll")) {
    return maskStudentId(s);
  }

  const hintTokens = new Set(hint.split(/[^a-z0-9]+/).filter(Boolean));
  let isNonPhoneCol = false;
  for (const t of hintTokens) {
    if (NON_PHONE_COL_TOKENS.has(t)) {
      isNonPhoneCol = true;
      break;
    }
  }
  let hasPhoneHint = false;
  for (const t of hintTokens) {
    if (PHONE_HINT_TOKENS.has(t)) {
      hasPhoneHint = true;
      break;
    }
  }

  const digits = s.replace(/[\s\-+().]/g, "");
  if (!isNonPhoneCol && /^\d{7,15}$/.test(digits)) {
    const hasPhonePunct = s.startsWith("+") || (s.includes("(") && s.includes(")"));
    if (hasPhoneHint || (hasPhonePunct && !s.startsWith("978-") && !s.startsWith("979-"))) {
      return maskPhone(s);
    }
  }

  if (
    /\bmember(?!ship)|captain/.test(hint) ||
    hint.includes("participant") ||
    hint.includes("lead") ||
    hint.includes("attendee") ||
    hint.includes("full_name") ||
    hint.includes("first_name") ||
    hint.includes("last_name")
  ) {
    return maskName(s);
  }
  return value;
}

export interface ColumnMaskMeta {
  type?: string;
  pii_subtype?: string | null;
  semantic_role?: string | null;
  mask_by_default?: boolean;
}

export function applyColumnMask(
  val: unknown,
  colMeta: ColumnMaskMeta | undefined | null,
  colName: string
): unknown {
  if (val === null || val === undefined) return null;
  if (colMeta?.mask_by_default) {
    const subtype = colMeta.pii_subtype;
    const role = colMeta.semantic_role;
    if (subtype === "email") return maskEmail(String(val));
    if (subtype === "phone") return maskPhone(String(val));
    if (subtype === "name") return maskName(String(val));
    if (role === "student_id") return maskStudentId(String(val));
    const s = String(val);
    return s.length > 2 ? `${s.slice(0, 2)}***` : "***";
  }
  return maskPersonalValue(val, colName);
}

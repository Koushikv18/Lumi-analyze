/**
 * Automated column classification and relationship/rollup inference.
 * Mirrors backend/app/schema_detector.py:
 * - Reads declared PKs, FKs, and views first before falling back to heuristic inference.
 * - Uses both column names and value distributions with ISBN/order/sequence guards for phones.
 */

import type {
  ColumnClass,
  ColumnSchema,
  InferredRelationship,
  RollupTableInfo,
  SchemaResponse,
} from "../types";
import { USN_VALUE_RE } from "./security";
import type { CellValue, DataTable, DeclaredForeignKey } from "./types";
import { parseDateValue, toFloat } from "./utils";

export type SchemaOverrides = Record<string, Record<string, ColumnClass>>;

export interface SchemaAdjustmentState {
  columnTypes?: Record<string, Record<string, ColumnClass>>;
  maskOverrides?: Record<string, Record<string, boolean>>;
  rollupExcludes?: Record<string, boolean>;
  addedRelationships?: InferredRelationship[];
  ignoredRelationshipIds?: string[];
}

const EMAIL_VAL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

const NON_PHONE_TOKENS = new Set([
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
  "zip",
  "postal",
  "pincode",
  "amount",
  "price",
  "revenue",
  "cost",
  "total",
  "fee",
  "salary",
  "age",
  "year",
  "score",
  "marks",
]);

const PHONE_HEADER_TOKENS = new Set([
  "phone",
  "mobile",
  "contact",
  "tel",
  "telephone",
  "whatsapp",
  "cell",
  "fax",
]);

function headerTokens(colName: string): string[] {
  return colName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function isValidIsbn10(raw: string): boolean {
  const clean = raw.replace(/[-\s]/g, "").toUpperCase();
  if (!/^\d{9}[\dX]$/.test(clean)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = clean[i];
    const d = ch === "X" ? 10 : Number(ch);
    sum += (10 - i) * d;
  }
  return sum % 11 === 0;
}

function isValidIsbn13(raw: string): boolean {
  const clean = raw.replace(/[-\s]/g, "");
  if (!/^(?:978|979)\d{10}$/.test(clean)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = Number(clean[i]);
    sum += i % 2 === 0 ? d : d * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(clean[12]);
}

function looksLikeSequentialNumbers(values: string[]): boolean {
  if (values.length < 4) return false;
  const nums: number[] = [];
  for (const s of values.slice(0, 50)) {
    const clean = s.replace(/[-\s]/g, "");
    if (!/^\d{6,15}$/.test(clean)) return false;
    nums.push(Number(clean));
  }
  let smallStepCount = 0;
  for (let i = 1; i < nums.length; i++) {
    const diff = Math.abs(nums[i] - nums[i - 1]);
    if (diff >= 1 && diff <= 5) smallStepCount++;
  }
  return smallStepCount >= Math.ceil((nums.length - 1) * 0.7);
}

function detectSemanticRole(
  colName: string,
  sampleStrs: string[],
  detectedType: ColumnClass
): string | null {
  const low = colName.toLowerCase().replace(/[_-]+/g, " ").trim();
  const tokens = new Set(headerTokens(colName));

  // Student ID / USN
  const usnHits = sampleStrs.filter((s) => USN_VALUE_RE.test(s.replace(/\s+/g, ""))).length;
  if (
    tokens.has("usn") ||
    low.includes("student id") ||
    low.includes("roll no") ||
    low.includes("roll number") ||
    low.includes("matric") ||
    (sampleStrs.length > 0 && usnHits / sampleStrs.length >= 0.5)
  ) {
    return "student_id";
  }

  // Team / Registration ID
  if (
    (tokens.has("team") || tokens.has("group") || tokens.has("reg") || tokens.has("registration") || tokens.has("ticket") || tokens.has("booking")) &&
    (tokens.has("id") || tokens.has("no") || tokens.has("code") || tokens.has("number"))
  ) {
    return "team_id";
  }

  // College / Institution
  if (
    tokens.has("college") ||
    tokens.has("institution") ||
    tokens.has("institute") ||
    tokens.has("university") ||
    tokens.has("organization") ||
    tokens.has("organisation") ||
    tokens.has("affiliation") ||
    low.includes("org name") ||
    low.includes("school name")
  ) {
    return "college";
  }

  // City / Location (non-ID, non-number)
  if (
    detectedType !== "number" &&
    detectedType !== "date" &&
    detectedType !== "personal_data" &&
    !tokens.has("id") &&
    !tokens.has("code") &&
    !tokens.has("pin") &&
    !tokens.has("pincode") &&
    !tokens.has("zip") &&
    (tokens.has("city") ||
      tokens.has("town") ||
      tokens.has("hometown") ||
      tokens.has("district") ||
      low === "location" ||
      low === "place" ||
      low === "native place" ||
      low === "city name" ||
      low.includes("city town"))
  ) {
    return "city";
  }

  // Department / Branch
  if (
    tokens.has("department") ||
    tokens.has("dept") ||
    tokens.has("branch") ||
    tokens.has("stream") ||
    tokens.has("major") ||
    tokens.has("specialization") ||
    (tokens.has("course") && !tokens.has("id"))
  ) {
    return "department";
  }

  // Attendance status
  if (
    tokens.has("attendance") ||
    tokens.has("attended") ||
    tokens.has("checkin") ||
    low.includes("check in") ||
    tokens.has("present")
  ) {
    return "attendance_status";
  }

  // Payment status vs fee amount
  if (
    tokens.has("payment") ||
    tokens.has("paid") ||
    low.includes("fee status") ||
    low.includes("txn status") ||
    low.includes("transaction status")
  ) {
    return detectedType === "number" ? "fee_amount" : "payment_status";
  }

  if (
    detectedType === "number" &&
    (tokens.has("fee") ||
      tokens.has("amount") ||
      tokens.has("price") ||
      tokens.has("revenue") ||
      tokens.has("cost") ||
      tokens.has("total"))
  ) {
    return "fee_amount";
  }

  // Event name
  if (
    (tokens.has("event") || tokens.has("competition") || tokens.has("workshop") || tokens.has("track")) &&
    !tokens.has("id") &&
    !tokens.has("date") &&
    detectedType !== "date"
  ) {
    return "event_name";
  }

  // Registration date
  if (
    detectedType === "date" &&
    (tokens.has("date") ||
      tokens.has("timestamp") ||
      tokens.has("time") ||
      tokens.has("created") ||
      tokens.has("registered") ||
      tokens.has("submitted") ||
      tokens.has("signup"))
  ) {
    return "registration_date";
  }

  return null;
}

export function classifyColumn(
  colName: string,
  values: CellValue[],
  dayfirst = false,
  isPrimaryKey = false
): ColumnSchema {
  const totalCount = values.length;
  const nonNullVals: CellValue[] = [];
  for (const v of values) {
    if (v !== null && v !== undefined && String(v).trim() !== "") {
      nonNullVals.push(v);
    }
  }
  const nonNullCount = nonNullVals.length;
  const missingCount = totalCount - nonNullCount;
  const missingPct = totalCount > 0 ? Number(((missingCount / totalCount) * 100).toFixed(2)) : 0;

  const strVals = nonNullVals.map((v) => String(v).trim());
  const uniqueCount = new Set(strVals).size;
  const sampleStrs = strVals.slice(0, 200);
  const sampleVals = nonNullVals.slice(0, 200);

  const tokens = headerTokens(colName);
  const tokenSet = new Set(tokens);
  const low = colName.toLowerCase().replace(/[_-]+/g, " ").trim();

  let colType: ColumnClass = "text";
  let piiSubtype: ColumnSchema["pii_subtype"] = null;
  let confidence = 0.75;
  let maskByDefault = false;

  if (nonNullCount === 0) {
    return {
      column: colName,
      type: "text",
      pii_subtype: null,
      semantic_role: null,
      confidence: 0.5,
      non_null_count: 0,
      missing_count: missingCount,
      missing_pct: missingPct,
      unique_count: 0,
      mask_by_default: false,
      is_primary_key: isPrimaryKey,
      key_source: isPrimaryKey ? "declared" : null,
    };
  }

  // 1. Declared Primary Key -> high confidence ID (unless it's explicitly student_id/email)
  // Check PII first for student_id/email/phone/name
  const emailHits = sampleStrs.filter((s) => EMAIL_VAL_RE.test(s)).length;
  const isEmailHeader = tokenSet.has("email") || low.includes("e-mail") || low === "mail";
  if ((sampleStrs.length > 0 && emailHits / sampleStrs.length >= 0.6) || (isEmailHeader && emailHits > 0)) {
    colType = "personal_data";
    piiSubtype = "email";
    confidence = 0.98;
    maskByDefault = true;
  } else {
    // Phone check WITH ISBN / order / sequence guards
    const isNonPhoneCol = tokens.some((t) => NON_PHONE_TOKENS.has(t));
    const hasPhoneHeader = tokens.some((t) => PHONE_HEADER_TOKENS.has(t));

    const isbnHits = sampleStrs.filter((s) => isValidIsbn10(s) || isValidIsbn13(s)).length;
    const looksIsbn = sampleStrs.length > 0 && isbnHits / sampleStrs.length >= 0.4;
    const looksSequential = looksLikeSequentialNumbers(sampleStrs);

    const phoneShapeHits = sampleStrs.filter((s) => {
      if (isValidIsbn10(s) || isValidIsbn13(s)) return false;
      const digits = s.replace(/[\s\-+().]/g, "");
      if (!/^\d{7,15}$/.test(digits)) return false;
      if (hasPhoneHeader) return true;
      const hasFormattedPhone =
        s.startsWith("+") || (s.includes("(") && s.includes(")"));
      const is10DigitMobile = digits.length === 10 && /^[6-9]/.test(digits);
      return hasFormattedPhone || is10DigitMobile;
    }).length;

    if (
      !isNonPhoneCol &&
      !looksIsbn &&
      !looksSequential &&
      sampleStrs.length > 0 &&
      ((hasPhoneHeader && phoneShapeHits / sampleStrs.length >= 0.4) ||
        (!hasPhoneHeader && phoneShapeHits / sampleStrs.length >= 0.75))
    ) {
      colType = "personal_data";
      piiSubtype = "phone";
      confidence = hasPhoneHeader ? 0.96 : 0.88;
      maskByDefault = true;
    } else {
      // Name column detection
      const nonPersonNameContext =
        tokenSet.has("college") ||
        tokenSet.has("event") ||
        tokenSet.has("org") ||
        tokenSet.has("organization") ||
        tokenSet.has("organisation") ||
        tokenSet.has("company") ||
        tokenSet.has("team") ||
        tokenSet.has("school") ||
        tokenSet.has("institution") ||
        tokenSet.has("institute") ||
        tokenSet.has("department") ||
        tokenSet.has("city") ||
        tokenSet.has("file") ||
        tokenSet.has("table") ||
        tokenSet.has("track") ||
        tokenSet.has("book") ||
        tokenSet.has("product") ||
        tokenSet.has("item") ||
        tokenSet.has("category");

      const isPersonNameHeader =
        !nonPersonNameContext &&
        (low === "name" ||
          low.includes("full name") ||
          low.includes("first name") ||
          low.includes("last name") ||
          low.includes("participant") ||
          low.includes("attendee") ||
          low.includes("student name") ||
          low.includes("member name") ||
          tokens.some((t) => ["participant", "attendee", "lead", "captain"].includes(t)));

      if (isPersonNameHeader) {
        colType = "personal_data";
        piiSubtype = "name";
        confidence = 0.92;
        maskByDefault = true;
      }
    }
  }

  // 2. Date / Number / ID / Category / Text if not personal_data
  if (colType !== "personal_data") {
    const usnHits = sampleStrs.filter((s) => USN_VALUE_RE.test(s.replace(/\s+/g, ""))).length;
    const isIdHeader =
      isPrimaryKey ||
      tokenSet.has("id") ||
      tokenSet.has("usn") ||
      tokenSet.has("uuid") ||
      tokenSet.has("sku") ||
      tokenSet.has("isbn") ||
      tokenSet.has("ean") ||
      tokenSet.has("upc") ||
      low.endsWith(" id") ||
      low.endsWith(" code") ||
      low.endsWith(" key") ||
      low.includes("order no") ||
      low.includes("invoice no") ||
      low.includes("roll no") ||
      low.includes("reg no") ||
      low.includes("team no") ||
      low.includes("registration");

    const dateHits = sampleVals.filter((v) => parseDateValue(v, dayfirst) !== null).length;
    const numHits = sampleVals.filter((v) => toFloat(v) !== null).length;
    const dateRatio = sampleVals.length > 0 ? dateHits / sampleVals.length : 0;
    const numRatio = sampleVals.length > 0 ? numHits / sampleVals.length : 0;
    const isMeasure = tokens.some((t) =>
      ["amount", "fee", "fees", "price", "cost", "revenue", "total", "score", "marks", "age", "qty", "quantity", "count", "pct", "rate", "salary", "balance", "year"].includes(t)
    );

    if (sampleStrs.length > 0 && usnHits / sampleStrs.length >= 0.5) {
      colType = "id";
      confidence = 0.96;
      maskByDefault = true;
    } else if (dateRatio >= 0.75 && numRatio < 0.75) {
      colType = "date";
      confidence = Number(Math.min(0.98, dateRatio).toFixed(2));
    } else if (isPrimaryKey || (isIdHeader && !isMeasure && numRatio < 1.01)) {
      // Check if it looks more like a pure numeric measure vs ID
      if (isPrimaryKey || !isMeasure) {
        colType = "id";
        confidence = isPrimaryKey ? 0.99 : 0.91;
      }
    } else if (numRatio >= 0.85) {
      colType = "number";
      confidence = Number(Math.min(0.98, numRatio).toFixed(2));
    } else {
      // Cardinality heuristic for category vs text vs synthetic code IDs
      const avgLen =
        sampleStrs.reduce((acc, s) => acc + s.length, 0) / Math.max(1, sampleStrs.length);
      const uniqueRatio = nonNullCount > 0 ? uniqueCount / nonNullCount : 0;
      const codePatternHits = sampleStrs.filter((s) => /^[A-Za-z0-9_-]{4,24}$/.test(s) && /\d/.test(s)).length;

      if (
        !isMeasure &&
        uniqueRatio >= 0.85 &&
        nonNullCount >= 5 &&
        codePatternHits / Math.max(1, sampleStrs.length) >= 0.8
      ) {
        colType = "id";
        confidence = 0.84;
      } else if (uniqueCount <= 50 || (uniqueRatio <= 0.45 && avgLen < 60)) {
        colType = "category";
        confidence = 0.86;
      } else {
        colType = "text";
        confidence = 0.78;
      }
    }
  }

  const semanticRole = detectSemanticRole(colName, sampleStrs, colType);
  if (semanticRole === "student_id") {
    maskByDefault = true;
    if (colType !== "personal_data") colType = "id";
  }

  return {
    column: colName,
    type: colType,
    pii_subtype: piiSubtype,
    semantic_role: semanticRole,
    confidence,
    non_null_count: nonNullCount,
    missing_count: missingCount,
    missing_pct: missingPct,
    unique_count: uniqueCount,
    mask_by_default: maskByDefault,
    is_primary_key: isPrimaryKey,
    key_source: isPrimaryKey ? "declared" : null,
  };
}

function getColumnKeySet(table: DataTable, colName: string): Set<string> {
  const s = new Set<string>();
  for (const row of table.rows) {
    const v = row[colName];
    if (v === null || v === undefined) continue;
    const txt = String(v).trim().toLowerCase();
    if (txt) s.add(txt);
  }
  return s;
}

export function inferSchemaAndRelationships(
  tables: Record<string, DataTable>,
  metas: Array<DataTable["meta"]>,
  declaredFks: DeclaredForeignKey[] = [],
  overrides: SchemaOverrides | SchemaAdjustmentState = {}
): SchemaResponse {
  const isStructured =
    overrides &&
    ("columnTypes" in overrides ||
      "maskOverrides" in overrides ||
      "rollupExcludes" in overrides ||
      "addedRelationships" in overrides ||
      "ignoredRelationshipIds" in overrides);
  const adj: SchemaAdjustmentState = isStructured
    ? (overrides as SchemaAdjustmentState)
    : { columnTypes: overrides as SchemaOverrides };

  const schemaTables: Record<string, ColumnSchema[]> = {};
  const tableObjects: SchemaResponse["table_objects"] = {};

  for (const meta of metas) {
    const table = tables[meta.name];
    if (!table) continue;
    const pkSet = new Set(meta.primary_keys ?? []);
    const tableTypeOverrides = adj.columnTypes?.[meta.name] ?? {};
    const tableMaskOverrides = adj.maskOverrides?.[meta.name] ?? {};

    tableObjects[meta.name] = {
      object_type: meta.object_type === "view" ? "view" : "table",
      primary_keys: meta.primary_keys ?? [],
      dayfirst: Boolean(meta.dayfirst),
    };

    const cols: ColumnSchema[] = [];
    for (const colName of table.columns) {
      const colVals = table.rows.map((r) => r[colName] ?? null);
      const detected = classifyColumn(
        colName,
        colVals,
        Boolean(meta.dayfirst),
        pkSet.has(colName)
      );

      const ov = tableTypeOverrides[colName];
      if (ov && ov !== detected.type) {
        detected.type = ov;
        detected.overridden = true;
        if (ov === "personal_data") {
          detected.mask_by_default = true;
        } else if (detected.semantic_role !== "student_id") {
          detected.mask_by_default = false;
        }
      }
      if (colName in tableMaskOverrides) {
        detected.mask_by_default = Boolean(tableMaskOverrides[colName]);
        detected.overridden = true;
      }
      cols.push(detected);
    }
    schemaTables[meta.name] = cols;
  }

  const relationships: InferredRelationship[] = [];
  const rollupTables: RollupTableInfo[] = [];
  const rollupTableSet = new Set<string>();

  // Rollup subset detection only for multi-sheet workbooks without declared relational FKs
  const nonViewMetas = metas.filter((m) => m.object_type !== "view");
  if (declaredFks.length === 0 && nonViewMetas.length >= 3) {
    for (const candidateMeta of nonViewMetas) {
      const candidateCols = schemaTables[candidateMeta.name] ?? [];
      const keyCol = candidateCols.find(
        (c) => c.type === "id" || c.pii_subtype === "email" || c.pii_subtype === "phone"
      );
      if (!keyCol) continue;
      const candidateKeys = getColumnKeySet(tables[candidateMeta.name], keyCol.column);
      if (candidateKeys.size < 4) continue;

      const otherMetas = nonViewMetas.filter((m) => m.name !== candidateMeta.name);
      const sourceTables = new Set<string>();
      let matchedKeys = 0;

      for (const other of otherMetas) {
        const otherCols = schemaTables[other.name] ?? [];
        const matchCol = otherCols.find(
          (oc) =>
            oc.column.toLowerCase() === keyCol.column.toLowerCase() ||
            (keyCol.pii_subtype && oc.pii_subtype === keyCol.pii_subtype) ||
            (keyCol.semantic_role && oc.semantic_role === keyCol.semantic_role)
        );
        if (!matchCol) continue;
        const otherKeys = getColumnKeySet(tables[other.name], matchCol.column);
        let overlapWithOther = 0;
        for (const k of candidateKeys) {
          if (otherKeys.has(k)) overlapWithOther++;
        }
        if (overlapWithOther > 0) {
          sourceTables.add(other.name);
        }
      }

      if (sourceTables.size >= 2) {
        const unionKeys = new Set<string>();
        for (const srcName of sourceTables) {
          const srcCols = schemaTables[srcName] ?? [];
          for (const oc of srcCols) {
            if (
              oc.column.toLowerCase() === keyCol.column.toLowerCase() ||
              (keyCol.pii_subtype && oc.pii_subtype === keyCol.pii_subtype) ||
              (keyCol.semantic_role && oc.semantic_role === keyCol.semantic_role)
            ) {
              for (const k of getColumnKeySet(tables[srcName], oc.column)) unionKeys.add(k);
            }
          }
        }
        for (const k of candidateKeys) {
          if (unionKeys.has(k)) matchedKeys++;
        }
        const coveragePct = (matchedKeys / candidateKeys.size) * 100;
        const totalOtherRows = otherMetas.reduce((acc, m) => acc + m.row_count, 0);
        if (coveragePct >= 70 && candidateMeta.row_count < totalOtherRows) {
          rollupTableSet.add(candidateMeta.name);
          rollupTables.push({
            table: candidateMeta.name,
            key_column: keyCol.column,
            coverage_pct: Number(coveragePct.toFixed(1)),
            matched_count: matchedKeys,
            total_keys: candidateKeys.size,
            source_tables: Array.from(sourceTables).sort(),
            exclude_from_totals: true,
          });
          relationships.push({
            id: `rollup_${candidateMeta.name}_${keyCol.column}`,
            type: "rollup_subset",
            source: "inferred",
            from_table: candidateMeta.name,
            from_column: keyCol.column,
            to_table: Array.from(sourceTables).slice(0, 3).join(", "),
            to_column: keyCol.column,
            overlap_count: matchedKeys,
            confidence: Number((coveragePct / 100).toFixed(2)),
            description: `'${candidateMeta.name}' (${coveragePct.toFixed(1)}% key overlap) is a rollup subset of other sheets`,
          });
        }
      }
    }
  }

  let relationshipSource: "declared" | "inferred" = "inferred";

  if (declaredFks.length > 0) {
    relationshipSource = "declared";
    declaredFks.forEach((fk, idx) => {
      const fromT = tables[fk.from_table];
      const toT = tables[fk.to_table];
      let overlap = 0;
      if (fromT && toT) {
        const s1 = getColumnKeySet(fromT, fk.from_column);
        const s2 = getColumnKeySet(toT, fk.to_column);
        for (const k of s1) {
          if (s2.has(k)) overlap++;
        }
      }
      relationships.push({
        id: `declared_fk_${idx}_${fk.from_table}_${fk.from_column}`,
        type: "foreign_key",
        source: "declared",
        from_table: fk.from_table,
        from_column: fk.from_column,
        to_table: fk.to_table,
        to_column: fk.to_column,
        overlap_count: overlap,
        confidence: 1.0,
        description: `Declared FK: ${fk.from_table}.${fk.from_column} -> ${fk.to_table}.${fk.to_column} (${overlap} matching keys)`,
      });
    });
  } else if (metas.length >= 2) {
    // Infer relationships only when zero foreign keys are declared
    const seenPairs = new Set<string>();
    for (let i = 0; i < metas.length; i++) {
      for (let j = i + 1; j < metas.length; j++) {
        const tA = metas[i];
        const tB = metas[j];
        if (rollupTableSet.has(tA.name) || rollupTableSet.has(tB.name)) continue;

        const colsA = schemaTables[tA.name] ?? [];
        const colsB = schemaTables[tB.name] ?? [];

        for (const ca of colsA) {
          const isEntityA = ca.type === "id" || ca.pii_subtype === "email" || ca.pii_subtype === "phone";
          if (!isEntityA) continue;

          for (const cb of colsB) {
            const isEntityB = cb.type === "id" || cb.pii_subtype === "email" || cb.pii_subtype === "phone";
            if (!isEntityB) continue;

            const nameMatch =
              ca.column.toLowerCase() === cb.column.toLowerCase() ||
              (ca.pii_subtype && ca.pii_subtype === cb.pii_subtype) ||
              (ca.semantic_role && ca.semantic_role === cb.semantic_role);
            if (!nameMatch) continue;

            const sA = getColumnKeySet(tables[tA.name], ca.column);
            const sB = getColumnKeySet(tables[tB.name], cb.column);
            if (sA.size < 2 || sB.size < 2) continue;

            let overlap = 0;
            for (const k of sA) {
              if (sB.has(k)) overlap++;
            }
            const minSize = Math.min(sA.size, sB.size);
            const ratio = overlap / minSize;
            if (overlap >= 2 && ratio >= 0.25) {
              const pairKey = `${tA.name}.${ca.column}->${tB.name}.${cb.column}`;
              if (seenPairs.has(pairKey)) continue;
              seenPairs.add(pairKey);

              const aIsUnique = sA.size >= tables[tA.name].rows.length * 0.9;
              const bIsUnique = sB.size >= tables[tB.name].rows.length * 0.9;
              const relType: InferredRelationship["type"] =
                aIsUnique !== bIsUnique ? "foreign_key" : "shared_entity";

              const [fromT, fromC, toT, toC] =
                bIsUnique && !aIsUnique
                  ? [tA.name, ca.column, tB.name, cb.column]
                  : [tB.name, cb.column, tA.name, ca.column];

              relationships.push({
                id: `inf_${fromT}_${fromC}_${toT}_${toC}`,
                type: relType,
                source: "inferred",
                from_table: fromT,
                from_column: fromC,
                to_table: toT,
                to_column: toC,
                overlap_count: overlap,
                confidence: Number(Math.min(0.98, ratio).toFixed(2)),
                description: `${fromT}.${fromC} <-> ${toT}.${toC} (${overlap} overlapping values)`,
              });
            }
          }
        }
      }
    }
  }

  for (const r of rollupTables) {
    if (adj.rollupExcludes && r.table in adj.rollupExcludes) {
      r.exclude_from_totals = Boolean(adj.rollupExcludes[r.table]);
    }
  }

  const ignoredSet = new Set(adj.ignoredRelationshipIds ?? []);
  const combinedRels = relationships.filter((r) => !ignoredSet.has(r.id));
  for (const added of adj.addedRelationships ?? []) {
    if (!ignoredSet.has(added.id)) {
      combinedRels.push(added);
    }
  }
  combinedRels.sort((a, b) => b.confidence - a.confidence);

  return {
    tables: schemaTables,
    table_objects: tableObjects,
    relationship_source: relationshipSource,
    relationships: combinedRels,
    rollup_tables: rollupTables,
  };
}

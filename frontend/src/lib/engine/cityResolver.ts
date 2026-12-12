/**
 * City/place name resolver:
 * 1. Normalizes case, punctuation, spacing, states, and PIN codes
 * 2. Matches editable city aliases + saved user review decisions + shared CITY_ALIASES
 * 3. Confidently merges minor spelling typos while protecting distinct places
 *    (e.g. Bengaluru Rural stays separate from Bengaluru / Bengaluru Urban)
 * 4. Flags uncertain spellings into the "Same city?" review queue with Undo support
 */

import { dump as yamlDump, load as yamlLoad } from "js-yaml";

import type { SchemaResponse } from "../types";
import { CITY_ALIASES, DEFAULT_CITY_ALIASES_YAML } from "./defaultCityAliases";
import { fuzzRatio } from "./orgResolver";
import type { DataTable } from "./types";

const INVALID_CITY_VALUES = new Set([
  "",
  "na",
  "n/a",
  "none",
  "null",
  "nil",
  "nan",
  "-",
  "--",
  "---",
  ".",
  "unknown",
  "city",
  "other",
  "others",
]);

// Trailing state / country tokens stripped after normalization
const STATE_OR_COUNTRY_SUFFIXES = [
  "andhra pradesh",
  "arunachal pradesh",
  "himachal pradesh",
  "madhya pradesh",
  "uttar pradesh",
  "tamil nadu",
  "west bengal",
  "jammu and kashmir",
  "karnataka",
  "kerala",
  "maharashtra",
  "telangana",
  "rajasthan",
  "gujarat",
  "punjab",
  "haryana",
  "odisha",
  "orissa",
  "assam",
  "bihar",
  "jharkhand",
  "chhattisgarh",
  "uttarakhand",
  "goa",
  "india",
  "ka",
  "kar",
  "tn",
  "mh",
  "kl",
  "ts",
  "ap",
  "wb",
  "up",
  "mp",
  "hr",
  "rj",
  "gj",
  "in",
];

// Modifiers that signify a distinct place and must never auto-merge with the base city
const DISTINCT_PLACE_QUALIFIERS = new Set([
  "rural",
  "north",
  "south",
  "east",
  "west",
  "new",
  "navi",
  "old",
  "greater",
  "cantt",
  "cantonment",
  "district",
  "dist",
]);

export interface CityAliasEntry {
  canonical: string;
  aliases?: string[];
  never_merge_with?: string[];
}

export interface CityAliasesConfig {
  cities: CityAliasEntry[];
  decisions: {
    accepted: Record<string, string>;
    rejected_pairs: Array<[string, string]>;
    never_merge: Array<[string, string]>;
  };
}

export interface NormalizedCity {
  raw: string;
  cleanRaw: string;
  coreNorm: string;
  qualifiers: Set<string>;
  isInvalid: boolean;
  invalidReason: string | null;
}

export interface CityResolvedItem {
  original: string;
  display_original: string;
  normalized: string;
  canonical: string;
  suggested_canonical: string | null;
  reviewed: boolean;
  reason: string;
  source: "user_decision" | "alias" | "normalized" | "fuzzy" | "distinct" | "invalid";
  row_count: number;
}

export interface CityResolverResponse {
  has_city_column: boolean;
  items: CityResolvedItem[];
  summary: {
    distinct_raw: number;
    distinct_valid_raw: number;
    distinct_canonical: number;
    auto_merged_variants: number;
    unreviewed_count: number;
  };
  canonical_counts: Array<{ canonical: string; count: number }>;
  raw_to_canonical: Record<string, string>;
}

export function normalizeCityName(rawValue: unknown): NormalizedCity {
  const rawStr = rawValue === null || rawValue === undefined ? "" : String(rawValue);
  const cleanRaw = rawStr.trim().replace(/\s+/g, " ");

  if (!cleanRaw) {
    return { raw: rawStr, cleanRaw, coreNorm: "", qualifiers: new Set(), isInvalid: true, invalidReason: "Blank value" };
  }
  const lowCheck = cleanRaw.toLowerCase();
  if (INVALID_CITY_VALUES.has(lowCheck)) {
    return { raw: rawStr, cleanRaw, coreNorm: "", qualifiers: new Set(), isInvalid: true, invalidReason: "Placeholder" };
  }
  if (/^[\d\s.,-]+$/.test(cleanRaw)) {
    return { raw: rawStr, cleanRaw, coreNorm: "", qualifiers: new Set(), isInvalid: true, invalidReason: "Number only" };
  }

  let work = cleanRaw;
  // Remove PIN codes (e.g. "560001", "560 098", "(560078)") and ZIP codes
  work = work.replace(/\b\d{3}\s?\d{3}\b/g, " ");
  work = work.replace(/\b\d{5}\b/g, " ");
  // Remove punctuation -> spaces
  work = work.replace(/[,.;:/\-_()]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

  // Strip trailing state / country tokens repeatedly (e.g., ", Karnataka, India")
  let changed = true;
  while (changed && work) {
    changed = false;
    for (const st of STATE_OR_COUNTRY_SUFFIXES) {
      if (work.endsWith(` ${st}`)) {
        const prefix = work.slice(0, work.length - st.length - 1).trim();
        if (prefix.length > 0) {
          work = prefix;
          changed = true;
          break;
        }
      }
    }
  }

  // Strip optional trailing "city" / "dist" only if non-empty prefix remains
  const tokens = work.split(" ").filter(Boolean);
  if (tokens.length >= 2 && tokens[tokens.length - 1] === "city") {
    tokens.pop();
  }

  const coreNorm = tokens.join(" ").trim();
  const qualifiers = new Set(tokens.filter((t) => DISTINCT_PLACE_QUALIFIERS.has(t)));

  return {
    raw: rawStr,
    cleanRaw,
    coreNorm,
    qualifiers,
    isInvalid: !coreNorm,
    invalidReason: !coreNorm ? "Empty after normalization" : null,
  };
}

export function parseCityAliasesYaml(yamlText?: string | null): CityAliasesConfig {
  const raw = yamlText && yamlText.trim() ? yamlText : DEFAULT_CITY_ALIASES_YAML;
  const loaded = (yamlLoad(raw) as Partial<CityAliasesConfig>) || {};
  return {
    cities: Array.isArray(loaded.cities) ? loaded.cities : [],
    decisions: {
      accepted: loaded.decisions?.accepted ? { ...loaded.decisions.accepted } : {},
      rejected_pairs: Array.isArray(loaded.decisions?.rejected_pairs)
        ? [...loaded.decisions.rejected_pairs]
        : [],
      never_merge: Array.isArray(loaded.decisions?.never_merge)
        ? [...loaded.decisions.never_merge]
        : [],
    },
  };
}

export function dumpCityAliasesYaml(cfg: CityAliasesConfig): string {
  return yamlDump(cfg, { noRefs: true, lineWidth: 120 });
}

function pairKey(a: string, b: string): string {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  return na <= nb ? `${na}|||${nb}` : `${nb}|||${na}`;
}

function hasIncompatibleQualifiers(a: NormalizedCity, b: NormalizedCity): boolean {
  if (a.qualifiers.size !== b.qualifiers.size) return true;
  for (const q of a.qualifiers) {
    if (!b.qualifiers.has(q)) return true;
  }
  return false;
}

export function resolveCities(
  valueCounts: Map<string, number> | Record<string, number>,
  aliasesYaml?: string | null
): Omit<CityResolverResponse, "has_city_column"> {
  const countsMap =
    valueCounts instanceof Map ? valueCounts : new Map(Object.entries(valueCounts));
  const cfg = parseCityAliasesYaml(aliasesYaml);
  const savedAccepted = cfg.decisions.accepted;
  const rejectedPairs = new Set(
    cfg.decisions.rejected_pairs.filter((p) => p.length === 2).map((p) => pairKey(p[0], p[1]))
  );
  const neverMergePairs = new Set(
    cfg.decisions.never_merge.filter((p) => p.length === 2).map((p) => pairKey(p[0], p[1]))
  );

  // Build normalized lookup from editable YAML + shared CITY_ALIASES
  const aliasToCanonical = new Map<string, string>();
  const canonicalNorms = new Map<string, NormalizedCity>();

  for (const [k, canon] of Object.entries(CITY_ALIASES)) {
    const nk = normalizeCityName(k);
    if (!nk.isInvalid && nk.coreNorm) {
      aliasToCanonical.set(nk.coreNorm, canon);
    }
    if (!canonicalNorms.has(canon)) {
      canonicalNorms.set(canon, normalizeCityName(canon));
    }
  }

  for (const entry of cfg.cities) {
    const canon = String(entry.canonical || "").trim();
    if (!canon) continue;
    canonicalNorms.set(canon, normalizeCityName(canon));
    for (const nm of entry.never_merge_with ?? []) {
      neverMergePairs.add(pairKey(canon, String(nm)));
    }
    for (const cand of [canon, ...(entry.aliases ?? [])]) {
      const nc = normalizeCityName(cand);
      if (!nc.isInvalid && nc.coreNorm) {
        aliasToCanonical.set(nc.coreNorm, canon);
      }
    }
  }

  const isForbidden = (a: string, b: string) => {
    const pk = pairKey(a, b);
    return neverMergePairs.has(pk) || rejectedPairs.has(pk);
  };

  // Normalize all distinct inputs
  const normMap = new Map<string, NormalizedCity>();
  const coreToPopularRaw = new Map<string, string>();
  const coreCounts = new Map<string, number>();

  for (const [rawVal, cnt] of countsMap.entries()) {
    const n = normalizeCityName(rawVal);
    normMap.set(rawVal, n);
    if (!n.isInvalid && n.coreNorm) {
      coreCounts.set(n.coreNorm, (coreCounts.get(n.coreNorm) ?? 0) + cnt);
      const prev = coreToPopularRaw.get(n.coreNorm);
      if (!prev || (countsMap.get(prev) ?? 0) < cnt) {
        coreToPopularRaw.set(n.coreNorm, n.cleanRaw);
      }
    }
  }

  // Known targets from data (for fuzzy matching against in-dataset cities)
  const sortedCores = Array.from(coreCounts.keys()).sort(
    (a, b) => (coreCounts.get(b) ?? 0) - (coreCounts.get(a) ?? 0) || a.localeCompare(b)
  );
  for (const core of sortedCores) {
    const canon = aliasToCanonical.get(core) ?? coreToPopularRaw.get(core)!;
    if (!canonicalNorms.has(canon)) {
      canonicalNorms.set(canon, normalizeCityName(canon));
    }
  }

  const items: CityResolvedItem[] = [];

  for (const [rawVal, count] of countsMap.entries()) {
    const n = normMap.get(rawVal)!;

    if (n.isInvalid) {
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: n.cleanRaw,
        suggested_canonical: null,
        reviewed: true,
        reason: n.invalidReason || "Blank or invalid value",
        source: "invalid",
        row_count: count,
      });
      continue;
    }

    // 1. Saved user decision
    if (rawVal in savedAccepted || n.coreNorm in savedAccepted) {
      const target = rawVal in savedAccepted ? savedAccepted[rawVal] : savedAccepted[n.coreNorm];
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: target,
        suggested_canonical: target,
        reviewed: true,
        reason: "Saved from your review",
        source: "user_decision",
        row_count: count,
      });
      continue;
    }

    // 2. Alias match (editable city aliases + shared CITY_ALIASES)
    const aliasCanon = aliasToCanonical.get(n.coreNorm);
    if (aliasCanon && !isForbidden(n.cleanRaw, aliasCanon)) {
      const strippedExtras = n.coreNorm !== n.cleanRaw.toLowerCase();
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: aliasCanon,
        suggested_canonical: aliasCanon,
        reviewed: true,
        reason:
          aliasCanon.toLowerCase() === n.coreNorm && strippedExtras
            ? "Same city after removing state or PIN code"
            : aliasCanon === n.cleanRaw
            ? "Standard city name"
            : `Known spelling of ${aliasCanon}`,
        source: "alias",
        row_count: count,
      });
      continue;
    }

    // 3. Exact normalized match within dataset (different case/punctuation/state/PIN)
    const popRaw = coreToPopularRaw.get(n.coreNorm);
    const sameCoreCount = Array.from(normMap.values()).filter(
      (other) => !other.isInvalid && other.coreNorm === n.coreNorm
    ).length;
    if (popRaw && sameCoreCount >= 2 && !isForbidden(n.cleanRaw, popRaw)) {
      const displayCanon = popRaw.replace(/\b\d{3}\s?\d{3}\b/g, "").replace(/[,\-]+$/g, "").trim() || popRaw;
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: displayCanon,
        suggested_canonical: displayCanon,
        reviewed: true,
        reason: "Same city name with spacing, case, state, or PIN differences",
        source: "normalized",
        row_count: count,
      });
      continue;
    }

    // 4. Guarded fuzzy matching (never merges incompatible qualifiers like Rural vs base/Urban)
    let bestCanon: string | null = null;
    let bestScore = 0;
    if (n.coreNorm.length >= 4) {
      for (const [canon, tnorm] of canonicalNorms.entries()) {
        if (!tnorm.coreNorm || tnorm.coreNorm === n.coreNorm) continue;
        if (isForbidden(n.cleanRaw, canon) || isForbidden(n.coreNorm, canon)) continue;
        if (hasIncompatibleQualifiers(n, tnorm)) continue;

        const score = fuzzRatio(n.coreNorm, tnorm.coreNorm);
        if (score > bestScore) {
          bestScore = score;
          bestCanon = canon;
        }
      }
    }

    // Confident auto-merge only if high similarity (>=90), length >=6, AND matching starting letter
    if (
      bestCanon &&
      bestScore >= 90 &&
      n.coreNorm.length >= 6 &&
      n.coreNorm[0] === (canonicalNorms.get(bestCanon)?.coreNorm[0] ?? "")
    ) {
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: bestCanon,
        suggested_canonical: bestCanon,
        reviewed: true,
        reason: `Close spelling variation of ${bestCanon}`,
        source: "fuzzy",
        row_count: count,
      });
    } else if (bestCanon && bestScore >= 72) {
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: n.cleanRaw,
        suggested_canonical: bestCanon,
        reviewed: false,
        reason: `Similar to ${bestCanon} — confirm if same city`,
        source: "fuzzy",
        row_count: count,
      });
    } else {
      items.push({
        original: rawVal,
        display_original: n.cleanRaw,
        normalized: n.coreNorm,
        canonical: n.cleanRaw,
        suggested_canonical: null,
        reviewed: true,
        reason: n.qualifiers.size > 0 ? "Separate area or district" : "Distinct city",
        source: "distinct",
        row_count: count,
      });
    }
  }

  items.sort((a, b) => {
    const ar = a.reviewed ? 1 : 0;
    const br = b.reviewed ? 1 : 0;
    if (ar !== br) return ar - br;
    if (b.row_count !== a.row_count) return b.row_count - a.row_count;
    return a.display_original.localeCompare(b.display_original);
  });

  const canonicalCounts = new Map<string, number>();
  const rawToCanonical: Record<string, string> = {};
  let validRawCount = 0;

  for (const it of items) {
    if (it.source !== "invalid") {
      validRawCount++;
      canonicalCounts.set(it.canonical, (canonicalCounts.get(it.canonical) ?? 0) + it.row_count);
      rawToCanonical[it.original] = it.canonical;
    }
  }

  return {
    items,
    summary: {
      distinct_raw: items.length,
      distinct_valid_raw: validRawCount,
      distinct_canonical: canonicalCounts.size,
      auto_merged_variants: Math.max(0, validRawCount - canonicalCounts.size),
      unreviewed_count: items.filter((i) => !i.reviewed).length,
    },
    canonical_counts: Array.from(canonicalCounts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([canonical, count]) => ({ canonical, count })),
    raw_to_canonical: rawToCanonical,
  };
}

export function extractCityData(
  tables: Record<string, DataTable>,
  schema: SchemaResponse,
  activeTables: string[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tname of activeTables) {
    const dt = tables[tname];
    if (!dt) continue;
    const cityCols = (schema.tables[tname] ?? [])
      .filter((c) => c.semantic_role === "city")
      .map((c) => c.column);

    for (const ccol of cityCols) {
      for (const row of dt.rows) {
        const raw = row[ccol];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim();
        if (!s) continue;
        counts.set(s, (counts.get(s) ?? 0) + 1);
      }
    }
  }
  return counts;
}

export function applyCityReviewDecision(
  aliasesYaml: string | null | undefined,
  action: "accept" | "reject" | "rename" | "split" | "undo" | "reset",
  original?: string | null,
  canonical?: string | null
): { config: CityAliasesConfig; yamlText: string } {
  const cfg = parseCityAliasesYaml(aliasesYaml);
  const dec = cfg.decisions;

  if (action === "reset") {
    dec.accepted = {};
    dec.rejected_pairs = [];
    dec.never_merge = [];
    return { config: cfg, yamlText: dumpCityAliasesYaml(cfg) };
  }

  if (!original) {
    throw new Error("Original city value is required.");
  }

  const nc = normalizeCityName(original);

  if (action === "accept" || action === "rename") {
    const target = (canonical || "").trim();
    if (!target) throw new Error("City name is required.");
    dec.accepted[original] = target;
    if (nc.coreNorm) dec.accepted[nc.coreNorm] = target;
    const pk = pairKey(original, target);
    dec.rejected_pairs = dec.rejected_pairs.filter((p) => pairKey(p[0], p[1]) !== pk);
  } else if (action === "reject") {
    dec.accepted[original] = nc.cleanRaw || original;
    if (canonical && canonical.trim()) {
      const pk = pairKey(original, canonical);
      if (!dec.rejected_pairs.some((p) => pairKey(p[0], p[1]) === pk)) {
        const pair: [string, string] =
          original.trim().toLowerCase() <= canonical.trim().toLowerCase()
            ? [original.trim(), canonical.trim()]
            : [canonical.trim(), original.trim()];
        dec.rejected_pairs.push(pair);
      }
    }
  } else if (action === "split") {
    dec.accepted[original] = nc.cleanRaw || original;
    if (canonical && canonical.trim() && canonical.trim() !== original) {
      const pk = pairKey(original, canonical);
      if (!dec.never_merge.some((p) => pairKey(p[0], p[1]) === pk)) {
        const pair: [string, string] =
          original.trim().toLowerCase() <= canonical.trim().toLowerCase()
            ? [original.trim(), canonical.trim()]
            : [canonical.trim(), original.trim()];
        dec.never_merge.push(pair);
      }
    }
  } else if (action === "undo") {
    delete dec.accepted[original];
    if (nc.coreNorm) delete dec.accepted[nc.coreNorm];
    const origLow = original.trim().toLowerCase();
    const coreLow = nc.coreNorm.toLowerCase();
    dec.rejected_pairs = dec.rejected_pairs.filter(
      (p) =>
        p[0].toLowerCase() !== origLow &&
        p[0].toLowerCase() !== coreLow &&
        p[1].toLowerCase() !== origLow &&
        p[1].toLowerCase() !== coreLow
    );
    dec.never_merge = dec.never_merge.filter(
      (p) =>
        p[0].toLowerCase() !== origLow &&
        p[0].toLowerCase() !== coreLow &&
        p[1].toLowerCase() !== origLow &&
        p[1].toLowerCase() !== coreLow
    );
  }

  return { config: cfg, yamlText: dumpCityAliasesYaml(cfg) };
}

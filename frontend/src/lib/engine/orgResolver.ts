/**
 * 5-stage organization/college name resolver:
 * 1. Normalize case, punctuation, spaced initials, abbreviations, and trailing cities
 * 2. Exact match against editable aliases.yaml + persisted user decisions
 * 3. Acronym matching (unambiguous short -> long form in data; ambiguous stays flagged)
 * 4. Guarded fuzzy matching (Indel token_sort_ratio with distinguishing-word & city guards)
 * 5. USN prefix evidence (learns prefix -> canonical; supports medium or flags conflicts)
 */

import { dump as yamlDump, load as yamlLoad } from "js-yaml";

import type { OrgResolvedItem, OrgResolverResponse, SchemaResponse } from "../types";
import { DEFAULT_ALIASES_YAML } from "./defaultAliases";
import { maskEmail } from "./security";
import type { DataTable } from "./types";

const STOPWORDS = new Set(["of", "and", "the", "for", "in", "at", "on", "to"]);

const DISTINGUISHING_WORDS = new Set([
  "institute",
  "college",
  "academy",
  "university",
  "school",
  "polytechnic",
  "campus",
  "center",
  "centre",
]);

const ABBREVIATION_MAP: Record<string, string> = {
  inst: "institute",
  instn: "institute",
  institution: "institute",
  institutions: "institute",
  tech: "technology",
  techl: "technology",
  technological: "technology",
  engg: "engineering",
  eng: "engineering",
  coll: "college",
  collage: "college",
  univ: "university",
  mgmt: "management",
  mgt: "management",
  sci: "science",
  acad: "academy",
};

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bengaluru: "Bengaluru",
  banglore: "Bengaluru",
  bengalore: "Bengaluru",
  bengalor: "Bengaluru",
  kumbalagodu: "Bengaluru",
  mysore: "Mysuru",
  mysuru: "Mysuru",
  shivamogga: "Shivamogga",
  shimoga: "Shivamogga",
  mangalore: "Mangaluru",
  mangaluru: "Mangaluru",
  belgaum: "Belagavi",
  belagavi: "Belagavi",
  hubli: "Hubballi",
  hubballi: "Hubballi",
  tumkur: "Tumakuru",
  tumakuru: "Tumakuru",
  chikmagalur: "Chikkamagaluru",
  chikkamagaluru: "Chikkamagaluru",
  bagalkot: "Bagalkot",
  bagalkote: "Bagalkot",
  bantakal: "Bantakal",
  coimbatore: "Coimbatore",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  pune: "Pune",
  mumbai: "Mumbai",
  delhi: "Delhi",
  "abu dhabi": "Abu Dhabi",
};

const INVALID_EXACT_VALUES = new Set([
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
  "college name",
  "college",
  "other",
  "others",
]);

const USN_PREFIX_RE = /^([0-9][A-Za-z]{2})\d{2}[A-Za-z]{2,3}\d{2,4}$/;

export interface NormalizedOrg {
  raw: string;
  cleanRaw: string;
  coreNorm: string;
  extractedCity: string | null;
  inlineAcronym: string | null;
  distinguishingWords: Set<string>;
  isInvalid: boolean;
  invalidReason: string | null;
}

export interface AliasOrgEntry {
  canonical: string;
  city?: string | null;
  usn_codes?: string[];
  never_merge_with?: string[];
  aliases?: string[];
}

export interface AliasesConfig {
  organizations: AliasOrgEntry[];
  ambiguous_acronyms: string[];
  decisions: {
    accepted: Record<string, string>;
    rejected_pairs: Array<[string, string]>;
    never_merge: Array<[string, string]>;
  };
}

/**
 * Exact Indel similarity matching rapidfuzz.fuzz.ratio (0..100).
 */
export function fuzzRatio(a: string, b: string): number {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return 100.0;
  if (n === 0 || m === 0) return 0.0;

  // Classic 1D DP for LCS length
  let prev = new Uint16Array(m + 1);
  let curr = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i++) {
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      if (chA === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1] + 1;
      } else {
        curr[j] = prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1];
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  const lcs = prev[m];
  return (2 * lcs * 100.0) / (n + m);
}

export function tokenSortRatio(a: string, b: string): number {
  const sa = a.trim().split(/\s+/).filter(Boolean).sort().join(" ");
  const sb = b.trim().split(/\s+/).filter(Boolean).sort().join(" ");
  return fuzzRatio(sa, sb);
}

function collapseSpacedInitials(text: string): string {
  let s = text.replace(/\b([A-Za-z])\.(?=\s*[A-Za-z])/g, "$1 ");
  s = s.replace(/\b([A-Za-z])\.(?=\s|$)/g, "$1");
  const tokens = s.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (tokens[i].length === 1 && /^[A-Za-z]$/.test(tokens[i])) {
      const run = [tokens[i]];
      let j = i + 1;
      while (j < tokens.length && tokens[j].length === 1 && /^[A-Za-z]$/.test(tokens[j])) {
        run.push(tokens[j]);
        j++;
      }
      if (run.length >= 2) {
        out.push(run.join(""));
        i = j;
        continue;
      }
    }
    out.push(tokens[i]);
    i++;
  }
  return out.join(" ");
}

export function normalizeOrgName(rawValue: unknown): NormalizedOrg {
  const rawStr = rawValue === null || rawValue === undefined ? "" : String(rawValue);
  const cleanRaw = rawStr.trim().replace(/\s+/g, " ");

  if (!cleanRaw) {
    return {
      raw: rawStr,
      cleanRaw,
      coreNorm: "",
      extractedCity: null,
      inlineAcronym: null,
      distinguishingWords: new Set(),
      isInvalid: true,
      invalidReason: "Blank value",
    };
  }
  if (cleanRaw.includes("@")) {
    return {
      raw: rawStr,
      cleanRaw: maskEmail(cleanRaw),
      coreNorm: "",
      extractedCity: null,
      inlineAcronym: null,
      distinguishingWords: new Set(),
      isInvalid: true,
      invalidReason: "Email in organization field",
    };
  }
  const lowCheck = cleanRaw.toLowerCase();
  if (INVALID_EXACT_VALUES.has(lowCheck) || lowCheck.startsWith("same as participant")) {
    return {
      raw: rawStr,
      cleanRaw,
      coreNorm: "",
      extractedCity: null,
      inlineAcronym: null,
      distinguishingWords: new Set(),
      isInvalid: true,
      invalidReason: "Placeholder or NA",
    };
  }
  if (/^[\d\s.,-]+$/.test(cleanRaw)) {
    return {
      raw: rawStr,
      cleanRaw,
      coreNorm: "",
      extractedCity: null,
      inlineAcronym: null,
      distinguishingWords: new Set(),
      isInvalid: true,
      invalidReason: "Numeric / punctuation only",
    };
  }

  let inlineAcronym: string | null = null;
  let work = cleanRaw.replace(/\(([^)]+)\)/g, (_m, g1: string) => {
    const inner = g1.trim();
    if (
      inner.length >= 2 &&
      inner.length <= 10 &&
      /^[A-Za-z0-9]+$/.test(inner.replace(/&/g, "")) &&
      inner.toLowerCase() !== "autonomous"
    ) {
      inlineAcronym = inner.toUpperCase();
    }
    return " ";
  });

  work = work.replace(/\s*-\s*(?:ka|out)\s*$/i, "");
  work = collapseSpacedInitials(work);
  work = work.replace(/&/g, " and ");
  work = work.replace(/[,.;:/\-_]+/g, " ");
  work = work.replace(/\s+/g, " ").trim().toLowerCase();

  let expanded = work
    .split(" ")
    .filter(Boolean)
    .map((tok) => ABBREVIATION_MAP[tok] ?? tok);

  let extractedCity: string | null = null;
  if (expanded.length >= 3) {
    const lastTwo = expanded.slice(-2).join(" ");
    if (lastTwo in CITY_ALIASES && expanded.length - 2 >= 2) {
      extractedCity = CITY_ALIASES[lastTwo];
      expanded = expanded.slice(0, -2);
    } else if (expanded[expanded.length - 1] in CITY_ALIASES && expanded.length - 1 >= 2) {
      extractedCity = CITY_ALIASES[expanded[expanded.length - 1]];
      expanded = expanded.slice(0, -1);
    }
  }

  while (expanded.length > 0 && (expanded[expanded.length - 1] === "in" || expanded[expanded.length - 1] === "at" || expanded[expanded.length - 1] === "from")) {
    expanded.pop();
  }

  const coreNorm = expanded.join(" ").trim();
  const distWords = new Set(expanded.filter((t) => DISTINGUISHING_WORDS.has(t)));

  return {
    raw: rawStr,
    cleanRaw,
    coreNorm,
    extractedCity,
    inlineAcronym,
    distinguishingWords: distWords,
    isInvalid: !coreNorm,
    invalidReason: !coreNorm ? "Empty after normalization" : null,
  };
}

function acronymCandidates(coreNorm: string): Set<string> {
  const words = coreNorm.split(" ").filter(Boolean);
  const cands = new Set<string>();
  if (words.length < 2) return cands;

  const allInit = words.map((w) => w[0]).join("");
  const noStop = words.filter((w) => !STOPWORDS.has(w));
  const noStopInit = noStop.map((w) => w[0]).join("");

  for (const c of [allInit, noStopInit]) {
    if (c.length >= 2) cands.add(c);
  }
  if (words[0].length >= 2 && words[0].length <= 5 && noStop.length >= 2) {
    cands.add(words[0] + noStop.slice(1).map((w) => w[0]).join(""));
  }
  return cands;
}

export function parseAliasesYaml(yamlText?: string | null): AliasesConfig {
  const raw = yamlText && yamlText.trim() ? yamlText : DEFAULT_ALIASES_YAML;
  const loaded = (yamlLoad(raw) as Partial<AliasesConfig>) || {};
  return {
    organizations: Array.isArray(loaded.organizations) ? loaded.organizations : [],
    ambiguous_acronyms: Array.isArray(loaded.ambiguous_acronyms) ? loaded.ambiguous_acronyms : [],
    decisions: {
      accepted: loaded.decisions?.accepted ? { ...loaded.decisions.accepted } : {},
      rejected_pairs: Array.isArray(loaded.decisions?.rejected_pairs) ? [...loaded.decisions.rejected_pairs] : [],
      never_merge: Array.isArray(loaded.decisions?.never_merge) ? [...loaded.decisions.never_merge] : [],
    },
  };
}

export function dumpAliasesYaml(cfg: AliasesConfig): string {
  return yamlDump(cfg, { noRefs: true, lineWidth: 120 });
}

function pairKey(a: string, b: string): string {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  return na <= nb ? `${na}|||${nb}` : `${nb}|||${na}`;
}

function hasIncompatibleDistinguishingWords(na: NormalizedOrg, nb: NormalizedOrg): boolean {
  if (na.distinguishingWords.size === 0 || nb.distinguishingWords.size === 0) return false;
  if (na.distinguishingWords.size !== nb.distinguishingWords.size) return true;
  for (const w of na.distinguishingWords) {
    if (!nb.distinguishingWords.has(w)) return true;
  }
  return false;
}

function hasConflictingCity(na: NormalizedOrg, nb: NormalizedOrg): boolean {
  if (na.extractedCity && nb.extractedCity) {
    return na.extractedCity !== nb.extractedCity;
  }
  return false;
}

function tokensFuzzyCompatible(coreA: string, coreB: string): boolean {
  const ta = new Set(coreA.split(" ").filter((t) => t && !STOPWORDS.has(t)));
  const tb = new Set(coreB.split(" ").filter((t) => t && !STOPWORDS.has(t)));
  const da = Array.from(ta).filter((t) => !tb.has(t)).sort();
  const db = Array.from(tb).filter((t) => !ta.has(t)).sort();
  if (da.length === 0 && db.length === 0) return true;
  if (da.length === 0 || db.length === 0) return true;

  for (const tok of da) {
    const best = Math.max(...db.map((other) => fuzzRatio(tok, other)));
    if (tok.length <= 4 && best < 95) return false;
    if (best < 75) return false;
  }
  for (const tok of db) {
    const best = Math.max(...da.map((other) => fuzzRatio(tok, other)));
    if (tok.length <= 4 && best < 95) return false;
    if (best < 75) return false;
  }
  return true;
}

export function resolveOrganizations(
  valueCounts: Map<string, number> | Record<string, number>,
  rowUsnsByValue: Record<string, Record<string, number>> = {},
  aliasesYaml?: string | null
): Omit<OrgResolverResponse, "has_org_column"> {
  const countsMap =
    valueCounts instanceof Map ? valueCounts : new Map(Object.entries(valueCounts));
  const cfg = parseAliasesYaml(aliasesYaml);
  const orgs = cfg.organizations;
  const ambiguousSet = new Set(cfg.ambiguous_acronyms.map((a) => String(a).trim().toLowerCase()));
  const savedAccepted = cfg.decisions.accepted;
  const rejectedPairs = new Set(
    cfg.decisions.rejected_pairs.filter((p) => p.length === 2).map((p) => pairKey(p[0], p[1]))
  );
  const neverMergePairs = new Set(
    cfg.decisions.never_merge.filter((p) => p.length === 2).map((p) => pairKey(p[0], p[1]))
  );

  const yamlNormToEntry = new Map<string, AliasOrgEntry>();
  const yamlUsnToCanon = new Map<string, string>();
  const yamlCanonToUsns = new Map<string, Set<string>>();

  for (const entry of orgs) {
    const canon = String(entry.canonical || "").trim();
    if (!canon) continue;
    const usnSet = yamlCanonToUsns.get(canon) ?? new Set<string>();
    yamlCanonToUsns.set(canon, usnSet);
    for (const code of entry.usn_codes ?? []) {
      const cu = String(code).trim().toUpperCase();
      if (cu) {
        yamlUsnToCanon.set(cu, canon);
        usnSet.add(cu);
      }
    }
    for (const nm of entry.never_merge_with ?? []) {
      neverMergePairs.add(pairKey(canon, String(nm)));
    }
    for (const cand of [canon, ...(entry.aliases ?? [])]) {
      const nc = normalizeOrgName(cand);
      if (!nc.isInvalid && nc.coreNorm) {
        yamlNormToEntry.set(nc.coreNorm, entry);
      }
      const cleanKey = String(cand).toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (cleanKey && !yamlNormToEntry.has(cleanKey)) {
        yamlNormToEntry.set(cleanKey, entry);
      }
    }
  }

  const isForbiddenMerge = (nameA: string, nameB: string): boolean => {
    const pk = pairKey(nameA, nameB);
    return neverMergePairs.has(pk) || rejectedPairs.has(pk);
  };

  // Stage 1: Normalize
  const normMap = new Map<string, NormalizedOrg>();
  for (const rawVal of countsMap.keys()) {
    normMap.set(rawVal, normalizeOrgName(rawVal));
  }

  const longFormGroups = new Map<string, string[]>();
  for (const [rawVal, norg] of normMap.entries()) {
    if (norg.isInvalid) continue;
    if (norg.coreNorm.split(" ").length >= 2 && norg.coreNorm.length >= 12) {
      const list = longFormGroups.get(norg.coreNorm) ?? [];
      list.push(rawVal);
      longFormGroups.set(norg.coreNorm, list);
    }
  }

  const longFormCanonical = new Map<string, string>();
  const longFormTotals = new Map<string, number>();
  for (const [core, members] of longFormGroups.entries()) {
    const total = members.reduce((acc, m) => acc + (countsMap.get(m) ?? 0), 0);
    longFormTotals.set(core, total);
    const yamlMatch = yamlNormToEntry.get(core);
    if (yamlMatch) {
      longFormCanonical.set(core, yamlMatch.canonical);
    } else {
      const best = [...members].sort((a, b) => {
        const diff = (countsMap.get(b) ?? 0) - (countsMap.get(a) ?? 0);
        if (diff !== 0) return diff;
        if (a.length !== b.length) return a.length - b.length;
        return b.localeCompare(a);
      })[0];
      longFormCanonical.set(core, normMap.get(best)!.cleanRaw);
    }
  }

  const sortedLongCores = Array.from(longFormGroups.keys()).sort((a, b) => {
    const diff = (longFormTotals.get(b) ?? 0) - (longFormTotals.get(a) ?? 0);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const yamlCanonNorms = orgs
    .filter((e) => Boolean(e.canonical))
    .map((e) => ({ canon: String(e.canonical), norm: normalizeOrgName(String(e.canonical)) }));

  const coreRedirects = new Map<string, string>();
  const yamlRedirects = new Map<string, string>();

  for (let idx = 0; idx < sortedLongCores.length; idx++) {
    const core = sortedLongCores[idx];
    if (yamlNormToEntry.has(core)) continue;
    const cnorm = normalizeOrgName(longFormCanonical.get(core)!);

    let matchedYaml = false;
    for (const { canon: ycanon, norm: ynorm } of yamlCanonNorms) {
      if (!ynorm.coreNorm || ynorm.coreNorm.length < 10) continue;
      if (isForbiddenMerge(cnorm.cleanRaw, ycanon)) continue;
      if (hasIncompatibleDistinguishingWords(cnorm, ynorm)) continue;
      if (hasConflictingCity(cnorm, ynorm)) continue;
      const score = tokenSortRatio(core, ynorm.coreNorm);
      if (score >= 92.0 && tokensFuzzyCompatible(core, ynorm.coreNorm)) {
        yamlRedirects.set(core, ycanon);
        longFormCanonical.set(core, ycanon);
        matchedYaml = true;
        break;
      }
    }
    if (matchedYaml) continue;

    for (let j = 0; j < idx; j++) {
      const higherCore = sortedLongCores[j];
      const targetCore = coreRedirects.get(higherCore) ?? higherCore;
      const hCanon = longFormCanonical.get(targetCore)!;
      const hnorm = normalizeOrgName(hCanon);
      if (isForbiddenMerge(cnorm.cleanRaw, hCanon)) continue;
      if (hasIncompatibleDistinguishingWords(cnorm, hnorm)) continue;
      if (hasConflictingCity(cnorm, hnorm)) continue;
      const score = tokenSortRatio(core, targetCore);
      if (score >= 92.0 && tokensFuzzyCompatible(core, targetCore)) {
        coreRedirects.set(core, targetCore);
        break;
      }
    }
  }

  for (const [core, targetCore] of coreRedirects.entries()) {
    longFormCanonical.set(core, longFormCanonical.get(targetCore)!);
  }

  const acronymToLongCores = new Map<string, Set<string>>();
  for (const core of longFormGroups.keys()) {
    const targetCore = coreRedirects.get(core) ?? core;
    for (const acr of acronymCandidates(core)) {
      const s = acronymToLongCores.get(acr) ?? new Set<string>();
      s.add(targetCore);
      acronymToLongCores.set(acr, s);
    }
    for (const m of longFormGroups.get(core) ?? []) {
      const inline = normMap.get(m)?.inlineAcronym;
      if (inline) {
        const key = inline.toLowerCase();
        const s = acronymToLongCores.get(key) ?? new Set<string>();
        s.add(targetCore);
        acronymToLongCores.set(key, s);
      }
    }
  }

  const canonicalTargets = new Map<string, NormalizedOrg>();
  for (const [core, canon] of longFormCanonical.entries()) {
    if (!coreRedirects.has(core) && !yamlRedirects.has(core)) {
      canonicalTargets.set(canon, normalizeOrgName(canon));
    }
  }
  for (const entry of orgs) {
    if (entry.canonical && !canonicalTargets.has(entry.canonical)) {
      canonicalTargets.set(entry.canonical, normalizeOrgName(entry.canonical));
    }
  }

  // Stages 2, 3, 4 per distinct raw value
  const results = new Map<string, OrgResolvedItem>();

  for (const [rawVal, count] of countsMap.entries()) {
    const norg = normMap.get(rawVal)!;

    if (norg.isInvalid) {
      results.set(rawVal, {
        original: rawVal,
        display_original: norg.cleanRaw,
        normalized: norg.coreNorm,
        city: norg.extractedCity,
        canonical: rawVal.includes("@") ? maskEmail(rawVal) : norg.cleanRaw,
        suggested_canonical: null,
        confidence: 0.0,
        tier: "low",
        reason: norg.invalidReason || "Blank or invalid organization value",
        stage: "normalize",
        row_count: count,
        reviewed: true,
        usn_evidence: null,
      });
      continue;
    }

    // Stage 2A: Saved user decision
    if (rawVal in savedAccepted || norg.coreNorm in savedAccepted) {
      const target = rawVal in savedAccepted ? savedAccepted[rawVal] : savedAccepted[norg.coreNorm];
      results.set(rawVal, {
        original: rawVal,
        display_original: norg.cleanRaw,
        normalized: norg.coreNorm,
        city: norg.extractedCity,
        canonical: target,
        suggested_canonical: target,
        confidence: 1.0,
        tier: "high",
        reason: "Saved from your review",
        stage: "user_decision",
        row_count: count,
        reviewed: true,
        usn_evidence: null,
      });
      continue;
    }

    // Stage 2B: aliases.yaml exact match
    const alnumKey = norg.coreNorm.replace(/[^a-z0-9]+/g, "");
    const yamlEntry = yamlNormToEntry.get(norg.coreNorm) ?? yamlNormToEntry.get(alnumKey);
    if (yamlEntry) {
      const canon = yamlEntry.canonical;
      const entryCity = yamlEntry.city ?? null;
      if (norg.extractedCity && entryCity && norg.extractedCity !== entryCity) {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: norg.cleanRaw,
          suggested_canonical: canon,
          confidence: 0.72,
          tier: "medium",
          reason: `Same name, different city (${norg.extractedCity} vs ${entryCity})`,
          stage: "aliases_yaml",
          row_count: count,
          reviewed: false,
          usn_evidence: null,
        });
      } else {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity || entryCity,
          canonical: canon,
          suggested_canonical: canon,
          confidence: 0.99,
          tier: "high",
          reason: "Known organization or alias",
          stage: "aliases_yaml",
          row_count: count,
          reviewed: true,
          usn_evidence: null,
        });
      }
      continue;
    }

    // Stage 2C: Normalized long-form cluster match
    const clusterCanon = longFormCanonical.get(norg.coreNorm);
    if (clusterCanon && !isForbiddenMerge(norg.cleanRaw, clusterCanon)) {
      const canonNorm = normalizeOrgName(clusterCanon);
      if (hasConflictingCity(norg, canonNorm)) {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: norg.cleanRaw,
          suggested_canonical: clusterCanon,
          confidence: 0.78,
          tier: "medium",
          reason: `Same name, different city (${norg.extractedCity} vs ${canonNorm.extractedCity})`,
          stage: "normalize",
          row_count: count,
          reviewed: false,
          usn_evidence: null,
        });
        continue;
      }
      const isRedirected = coreRedirects.has(norg.coreNorm) || yamlRedirects.has(norg.coreNorm);
      const hasMulti = (longFormGroups.get(norg.coreNorm)?.length ?? 0) >= 2;
      if (isRedirected || hasMulti) {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: clusterCanon,
          suggested_canonical: clusterCanon,
          confidence: isRedirected ? 0.94 : 0.97,
          tier: "high",
          reason: isRedirected
            ? "Spelling or typo variation"
            : "Same wording with punctuation or spacing differences",
          stage: isRedirected ? "fuzzy" : "normalize",
          row_count: count,
          reviewed: true,
          usn_evidence: null,
        });
      } else {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: clusterCanon,
          suggested_canonical: null,
          confidence: 0.9,
          tier: "low",
          reason: "Distinct organization",
          stage: "distinct",
          row_count: count,
          reviewed: true,
          usn_evidence: null,
        });
      }
      continue;
    }

    // Stage 3: Acronym matching
    const isShortForm =
      norg.coreNorm.split(" ").filter(Boolean).length <= 2 &&
      alnumKey.length >= 2 &&
      alnumKey.length <= 9;
    if (isShortForm) {
      const candidateCores = Array.from(acronymToLongCores.get(alnumKey) ?? []).filter((c) => {
        const target = longFormCanonical.get(c)!;
        return (
          !isForbiddenMerge(norg.cleanRaw, target) &&
          !hasConflictingCity(norg, normalizeOrgName(target))
        );
      });
      const matchingCanons = Array.from(
        new Set(candidateCores.map((c) => longFormCanonical.get(c)!))
      ).sort();

      if (
        matchingCanons.length >= 2 ||
        (ambiguousSet.has(alnumKey) && matchingCanons.length !== 1) ||
        (ambiguousSet.has(alnumKey) && !norg.extractedCity)
      ) {
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: norg.cleanRaw,
          suggested_canonical: matchingCanons.length === 1 ? matchingCanons[0] : null,
          candidates: matchingCanons,
          confidence: 0.55,
          tier: matchingCanons.length > 0 ? "medium" : "low",
          reason:
            matchingCanons.length > 0
              ? `Matches multiple colleges (${matchingCanons.join(", ")})`
              : "Short abbreviation could match more than one college",
          stage: "acronym",
          row_count: count,
          reviewed: matchingCanons.length === 0,
          usn_evidence: null,
        });
        continue;
      }

      if (matchingCanons.length === 1 && alnumKey.length >= 3) {
        const canon = matchingCanons[0];
        results.set(rawVal, {
          original: rawVal,
          display_original: norg.cleanRaw,
          normalized: norg.coreNorm,
          city: norg.extractedCity,
          canonical: canon,
          suggested_canonical: canon,
          confidence: 0.92,
          tier: "high",
          reason: `Abbreviation of ${canon}`,
          stage: "acronym",
          row_count: count,
          reviewed: true,
          usn_evidence: null,
        });
        continue;
      }
    }

    // Stage 4: Guarded fuzzy matching
    let bestCanon: string | null = null;
    let bestScore = 0.0;
    if (norg.coreNorm.length >= 10 && !isShortForm) {
      for (const [canon, tnorm] of canonicalTargets.entries()) {
        if (!tnorm.coreNorm || tnorm.coreNorm.length < 10) continue;
        if (isForbiddenMerge(norg.cleanRaw, canon) || isForbiddenMerge(norg.coreNorm, canon)) continue;
        if (hasIncompatibleDistinguishingWords(norg, tnorm)) continue;
        if (hasConflictingCity(norg, tnorm)) continue;

        let score = tokenSortRatio(norg.coreNorm, tnorm.coreNorm);
        if (!tokensFuzzyCompatible(norg.coreNorm, tnorm.coreNorm) && score >= 90) {
          score = Math.min(score, 86.0);
        }
        if (score > bestScore) {
          bestScore = score;
          bestCanon = canon;
        }
      }
    }

    if (bestCanon !== null && bestScore >= 92.0) {
      results.set(rawVal, {
        original: rawVal,
        display_original: norg.cleanRaw,
        normalized: norg.coreNorm,
        city: norg.extractedCity,
        canonical: bestCanon,
        suggested_canonical: bestCanon,
        confidence: Number((bestScore / 100.0).toFixed(2)),
        tier: "high",
        reason: `Close spelling variation of ${bestCanon}`,
        stage: "fuzzy",
        row_count: count,
        reviewed: true,
        usn_evidence: null,
      });
    } else if (bestCanon !== null && bestScore >= 80.0) {
      results.set(rawVal, {
        original: rawVal,
        display_original: norg.cleanRaw,
        normalized: norg.coreNorm,
        city: norg.extractedCity,
        canonical: norg.cleanRaw,
        suggested_canonical: bestCanon,
        confidence: Number((bestScore / 100.0).toFixed(2)),
        tier: "medium",
        reason: `Similar to ${bestCanon} — confirm if same college`,
        stage: "fuzzy",
        row_count: count,
        reviewed: false,
        usn_evidence: null,
      });
    } else {
      results.set(rawVal, {
        original: rawVal,
        display_original: norg.cleanRaw,
        normalized: norg.coreNorm,
        city: norg.extractedCity,
        canonical: norg.cleanRaw,
        suggested_canonical: null,
        confidence: bestScore > 0 ? Number((bestScore / 100.0).toFixed(2)) : 0.4,
        tier: "low",
        reason: "Listed as its own organization",
        stage: "unmatched",
        row_count: count,
        reviewed: true,
        usn_evidence: null,
      });
    }
  }

  // Stage 5: USN Evidence
  const learnedUsnCounts = new Map<string, Map<string, number>>();
  for (const [rawVal, res] of results.entries()) {
    if ((res.tier === "high" || res.stage === "distinct") && !normMap.get(rawVal)?.isInvalid) {
      const usnCtr = rowUsnsByValue[rawVal];
      if (!usnCtr) continue;
      for (const [code, cnt] of Object.entries(usnCtr)) {
        const inner = learnedUsnCounts.get(code) ?? new Map<string, number>();
        inner.set(res.canonical, (inner.get(res.canonical) ?? 0) + cnt);
        learnedUsnCounts.set(code, inner);
      }
    }
  }

  const learnedUsnMap = new Map<string, string>(yamlUsnToCanon);
  const canonToLearnedUsns = new Map<string, Set<string>>();
  for (const [k, s] of yamlCanonToUsns.entries()) {
    canonToLearnedUsns.set(k, new Set(s));
  }

  for (const [code, ctr] of learnedUsnCounts.entries()) {
    let totalCode = 0;
    let topCanon = "";
    let topCnt = -1;
    for (const [c, cnt] of ctr.entries()) {
      totalCode += cnt;
      if (cnt > topCnt) {
        topCnt = cnt;
        topCanon = c;
      }
    }
    if (totalCode >= 2 && topCnt / totalCode >= 0.7) {
      if (!learnedUsnMap.has(code)) learnedUsnMap.set(code, topCanon);
      const set = canonToLearnedUsns.get(topCanon) ?? new Set<string>();
      set.add(code);
      canonToLearnedUsns.set(topCanon, set);
    }
  }

  for (const [rawVal, res] of results.entries()) {
    if (normMap.get(rawVal)?.isInvalid) continue;
    const usnCtr = rowUsnsByValue[rawVal];
    if (!usnCtr || Object.keys(usnCtr).length === 0) continue;

    let totalU = 0;
    let domCode = "";
    let domCnt = -1;
    for (const [code, cnt] of Object.entries(usnCtr)) {
      totalU += cnt;
      if (cnt > domCnt) {
        domCnt = cnt;
        domCode = code;
      }
    }
    const domRatio = domCnt / Math.max(1, totalU);
    const usnOwner = learnedUsnMap.get(domCode) ?? null;

    res.usn_evidence = {
      dominant_code: domCode,
      code_count: domCnt,
      total_with_usn: totalU,
      learned_canonical: usnOwner,
    };

    const targetCanon = res.suggested_canonical || res.canonical;
    if (res.stage === "user_decision") continue;

    if (
      res.tier === "medium" &&
      res.suggested_canonical &&
      usnOwner === res.suggested_canonical &&
      domRatio >= 0.6
    ) {
      res.confidence = Number(Math.min(0.95, res.confidence + 0.05).toFixed(2));
      res.reason = `${res.reason} + USN ${domCode} supports`;
      if (res.confidence >= 0.9 && res.stage === "fuzzy") {
        res.tier = "high";
        res.canonical = res.suggested_canonical;
        res.reviewed = true;
      }
    } else if (
      res.tier === "high" &&
      usnOwner !== null &&
      usnOwner !== targetCanon &&
      domCnt >= 2 &&
      domRatio >= 0.6 &&
      !(canonToLearnedUsns.get(targetCanon)?.has(domCode))
    ) {
      res.tier = "medium";
      res.canonical = res.display_original;
      res.suggested_canonical = targetCanon === res.display_original ? usnOwner : targetCanon;
      res.reviewed = false;
      res.confidence = Number(Math.min(res.confidence, 0.75).toFixed(2));
      res.reason = `${res.reason} | USN conflict: rows carry ${domCode} (${usnOwner})`;
    }
  }

  const resolvedList = Array.from(results.values()).sort((a, b) => {
    const ap = a.tier === "medium" && !a.reviewed ? 0 : 1;
    const bp = b.tier === "medium" && !b.reviewed ? 0 : 1;
    if (ap !== bp) return ap - bp;
    if (b.row_count !== a.row_count) return b.row_count - a.row_count;
    return a.display_original.localeCompare(b.display_original);
  });

  const canonicalCounts = new Map<string, number>();
  let distinctValidRaw = 0;
  for (const r of resolvedList) {
    if (!normMap.get(r.original)?.isInvalid) {
      distinctValidRaw++;
      canonicalCounts.set(r.canonical, (canonicalCounts.get(r.canonical) ?? 0) + r.row_count);
    }
  }

  const unreviewedCount = resolvedList.filter((r) => !r.reviewed).length;
  // Auto-merged variants = raw distinct valid values minus final distinct organizations
  const autoMergedCount = Math.max(0, distinctValidRaw - canonicalCounts.size);

  const learnedSorted: Record<string, string> = {};
  for (const key of Array.from(learnedUsnMap.keys()).sort()) {
    learnedSorted[key] = learnedUsnMap.get(key)!;
  }

  return {
    items: resolvedList,
    summary: {
      distinct_raw: resolvedList.length,
      distinct_valid_raw: distinctValidRaw,
      distinct_canonical: canonicalCounts.size,
      auto_merged_variants: autoMergedCount,
      unreviewed_count: unreviewedCount,
      learned_usn_codes: learnedSorted,
    },
    canonical_counts: Array.from(canonicalCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([canonical, count]) => ({ canonical, count })),
  };
}

export function extractCollegeAndUsnData(
  tables: Record<string, DataTable>,
  schema: SchemaResponse,
  activeTables: string[]
): { counts: Map<string, number>; usnsByVal: Record<string, Record<string, number>> } {
  const counts = new Map<string, number>();
  const usnsByVal: Record<string, Record<string, number>> = {};

  for (const tname of activeTables) {
    const dt = tables[tname];
    if (!dt) continue;
    const tSchema = schema.tables[tname] ?? [];
    const collegeCols = tSchema.filter((c) => c.semantic_role === "college").map((c) => c.column);
    const usnCol = tSchema.find((c) => c.semantic_role === "student_id")?.column ?? null;

    for (const ccol of collegeCols) {
      for (const row of dt.rows) {
        const raw = row[ccol];
        if (raw === null || raw === undefined) continue;
        const s = String(raw).trim();
        if (!s) continue;
        counts.set(s, (counts.get(s) ?? 0) + 1);
        if (usnCol) {
          const uval = row[usnCol];
          if (uval !== null && uval !== undefined) {
            const usnClean = String(uval).trim().replace(/\s+/g, "").toUpperCase();
            const m = USN_PREFIX_RE.exec(usnClean);
            if (m) {
              const bucket = usnsByVal[s] ?? {};
              bucket[m[1]] = (bucket[m[1]] ?? 0) + 1;
              usnsByVal[s] = bucket;
            }
          }
        }
      }
    }
  }
  return { counts, usnsByVal };
}

export function applyReviewDecision(
  aliasesYaml: string | null | undefined,
  action: "accept" | "reject" | "rename" | "split" | "undo" | "reset",
  original?: string | null,
  canonical?: string | null
): { config: AliasesConfig; yamlText: string } {
  const cfg = parseAliasesYaml(aliasesYaml);
  const dec = cfg.decisions;

  if (action === "reset") {
    dec.accepted = {};
    dec.rejected_pairs = [];
    dec.never_merge = [];
    return { config: cfg, yamlText: dumpAliasesYaml(cfg) };
  }

  if (!original) {
    throw new Error("Original organization value is required.");
  }

  const norg = normalizeOrgName(original);

  if (action === "accept") {
    const target = (canonical || "").trim();
    if (!target) throw new Error("Canonical target is required to accept a merge.");
    dec.accepted[original] = target;
    if (norg.coreNorm) dec.accepted[norg.coreNorm] = target;
    const pk = pairKey(original, target);
    dec.rejected_pairs = dec.rejected_pairs.filter((p) => pairKey(p[0], p[1]) !== pk);
  } else if (action === "rename") {
    const target = (canonical || "").trim();
    if (!target) throw new Error("New canonical name is required for rename.");
    dec.accepted[original] = target;
    if (norg.coreNorm) dec.accepted[norg.coreNorm] = target;
  } else if (action === "reject") {
    dec.accepted[original] = norg.cleanRaw || original;
    if (canonical && canonical.trim()) {
      const pk = pairKey(original, canonical);
      if (!dec.rejected_pairs.some((p) => pairKey(p[0], p[1]) === pk)) {
        const sortedPair: [string, string] =
          original.trim().toLowerCase() <= canonical.trim().toLowerCase()
            ? [original.trim(), canonical.trim()]
            : [canonical.trim(), original.trim()];
        dec.rejected_pairs.push(sortedPair);
      }
    }
  } else if (action === "split") {
    dec.accepted[original] = norg.cleanRaw || original;
    if (canonical && canonical.trim() && canonical.trim() !== original) {
      const pk = pairKey(original, canonical);
      if (!dec.never_merge.some((p) => pairKey(p[0], p[1]) === pk)) {
        const sortedPair: [string, string] =
          original.trim().toLowerCase() <= canonical.trim().toLowerCase()
            ? [original.trim(), canonical.trim()]
            : [canonical.trim(), original.trim()];
        dec.never_merge.push(sortedPair);
      }
    }
  } else if (action === "undo") {
    delete dec.accepted[original];
    if (norg.coreNorm) delete dec.accepted[norg.coreNorm];
    const origLow = original.trim().toLowerCase();
    const coreLow = norg.coreNorm.toLowerCase();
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

  return { config: cfg, yamlText: dumpAliasesYaml(cfg) };
}

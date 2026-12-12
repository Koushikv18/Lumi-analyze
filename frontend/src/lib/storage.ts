/**
 * Local preference persistence in localStorage.
 * PRIVACY GUARANTEE: Only stores user organization alias/review decisions and
 * schema metadata overrides. Uploaded rows, cell values, or PII are NEVER stored on disk.
 */

import { DEFAULT_ALIASES_YAML } from "./engine/defaultAliases";
import { DEFAULT_CITY_ALIASES_YAML } from "./engine/defaultCityAliases";
import type { SchemaAdjustmentState } from "./engine/schemaDetector";
import type { ColumnClass, InferredRelationship } from "./types";

const ALIASES_STORAGE_KEY = "lumi_analyze_aliases_yaml_v1";
const CITY_ALIASES_STORAGE_KEY = "lumi_analyze_city_aliases_yaml_v1";
const SCHEMA_OVERRIDES_PREFIX = "lumi_analyze_schema_adj_v1_";

function hasStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function loadStoredAliasesYaml(): string {
  if (!hasStorage()) return DEFAULT_ALIASES_YAML;
  try {
    const saved = window.localStorage.getItem(ALIASES_STORAGE_KEY);
    return saved && saved.trim() ? saved : DEFAULT_ALIASES_YAML;
  } catch {
    return DEFAULT_ALIASES_YAML;
  }
}

export function saveStoredAliasesYaml(yamlText: string): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(ALIASES_STORAGE_KEY, yamlText);
  } catch {
    // ignore storage quota errors
  }
}

export function loadStoredCityAliasesYaml(): string {
  if (!hasStorage()) return DEFAULT_CITY_ALIASES_YAML;
  try {
    const saved = window.localStorage.getItem(CITY_ALIASES_STORAGE_KEY);
    return saved && saved.trim() ? saved : DEFAULT_CITY_ALIASES_YAML;
  } catch {
    return DEFAULT_CITY_ALIASES_YAML;
  }
}

export function saveStoredCityAliasesYaml(yamlText: string): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(CITY_ALIASES_STORAGE_KEY, yamlText);
  } catch {
    // ignore storage quota errors
  }
}

export function computeSchemaFingerprint(
  filename: string,
  tables: Record<string, Array<{ column: string }>>
): string {
  const parts = Object.entries(tables)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([t, cols]) => `${t}:${cols.map((c) => c.column).join(",")}`);
  const raw = `${filename}|${parts.join(";")}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

export function loadStoredSchemaAdjustments(fingerprint: string): SchemaAdjustmentState {
  if (!hasStorage()) return {};
  try {
    const raw = window.localStorage.getItem(`${SCHEMA_OVERRIDES_PREFIX}${fingerprint}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SchemaAdjustmentState;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeAdjustments(fingerprint: string, next: SchemaAdjustmentState): SchemaAdjustmentState {
  if (hasStorage()) {
    try {
      window.localStorage.setItem(`${SCHEMA_OVERRIDES_PREFIX}${fingerprint}`, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function saveStoredColumnType(
  fingerprint: string,
  table: string,
  column: string,
  type: ColumnClass
): SchemaAdjustmentState {
  const curr = loadStoredSchemaAdjustments(fingerprint);
  return writeAdjustments(fingerprint, {
    ...curr,
    columnTypes: {
      ...(curr.columnTypes ?? {}),
      [table]: { ...(curr.columnTypes?.[table] ?? {}), [column]: type },
    },
  });
}

export function saveStoredColumnMask(
  fingerprint: string,
  table: string,
  column: string,
  mask: boolean
): SchemaAdjustmentState {
  const curr = loadStoredSchemaAdjustments(fingerprint);
  return writeAdjustments(fingerprint, {
    ...curr,
    maskOverrides: {
      ...(curr.maskOverrides ?? {}),
      [table]: { ...(curr.maskOverrides?.[table] ?? {}), [column]: mask },
    },
  });
}

export function saveStoredRollupExclude(
  fingerprint: string,
  table: string,
  exclude: boolean
): SchemaAdjustmentState {
  const curr = loadStoredSchemaAdjustments(fingerprint);
  return writeAdjustments(fingerprint, {
    ...curr,
    rollupExcludes: { ...(curr.rollupExcludes ?? {}), [table]: exclude },
  });
}

export function saveAddedRelationship(
  fingerprint: string,
  rel: InferredRelationship
): SchemaAdjustmentState {
  const curr = loadStoredSchemaAdjustments(fingerprint);
  return writeAdjustments(fingerprint, {
    ...curr,
    addedRelationships: [...(curr.addedRelationships ?? []), rel],
  });
}

export function saveIgnoredRelationship(
  fingerprint: string,
  relId: string
): SchemaAdjustmentState {
  const curr = loadStoredSchemaAdjustments(fingerprint);
  const ignored = new Set(curr.ignoredRelationshipIds ?? []);
  ignored.add(relId);
  return writeAdjustments(fingerprint, {
    ...curr,
    addedRelationships: (curr.addedRelationships ?? []).filter((r) => r.id !== relId),
    ignoredRelationshipIds: Array.from(ignored),
  });
}

export function clearStoredSchemaAdjustments(fingerprint: string): SchemaAdjustmentState {
  if (hasStorage()) {
    try {
      window.localStorage.removeItem(`${SCHEMA_OVERRIDES_PREFIX}${fingerprint}`);
    } catch {
      // ignore
    }
  }
  return {};
}

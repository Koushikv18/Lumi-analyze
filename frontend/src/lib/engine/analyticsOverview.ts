/**
 * Automatic overview metrics: KPIs, table summaries, missing columns,
 * numeric histograms, time trends, and top categories (with canonical org names).
 */

import type { OverviewResponse, SchemaResponse } from "../types";
import { extractCityData, normalizeCityName, resolveCities } from "./cityResolver";
import { extractCollegeAndUsnData, normalizeOrgName, resolveOrganizations } from "./orgResolver";
import { applyColumnMask } from "./security";
import type { DataTable } from "./types";
import { formatIsoDateOnly, formatMonthPeriod, medianOfSorted, parseDateValue, toFloat } from "./utils";

function countDuplicateRows(table: DataTable): number {
  const seen = new Set<string>();
  let dups = 0;
  for (const row of table.rows) {
    const key = table.columns
      .map((c) => {
        const v = row[c];
        return v === null || v === undefined ? "\0NULL" : String(v);
      })
      .join("\u0001");
    if (seen.has(key)) dups++;
    else seen.add(key);
  }
  return dups;
}

function buildHistogram(values: number[], bins = 8): Array<{ range: string; count: number }> {
  if (values.length === 0) return [];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  if (minVal === maxVal) {
    return [{ range: `${Number(minVal.toFixed(2))}`, count: values.length }];
  }
  const width = (maxVal - minVal) / bins;
  const counts = new Array<number>(bins).fill(0);
  for (const v of values) {
    let idx = Math.floor((v - minVal) / width);
    if (idx >= bins) idx = bins - 1;
    if (idx < 0) idx = 0;
    counts[idx]++;
  }
  const fmt = (n: number) =>
    Number.isInteger(n) || Math.abs(n) >= 100 ? String(Math.round(n)) : n.toFixed(1);
  return counts.map((count, i) => {
    const low = minVal + i * width;
    const high = minVal + (i + 1) * width;
    return { range: `${fmt(low)}-${fmt(high)}`, count };
  });
}

export function computeOverviewMetrics(
  tables: Record<string, DataTable>,
  metas: Array<DataTable["meta"]>,
  schema: SchemaResponse,
  aliasesYaml?: string | null,
  includeRollups = false,
  cityAliasesYaml?: string | null
): OverviewResponse {
  const excludedSet = new Set(
    includeRollups
      ? []
      : (schema.rollup_tables ?? []).filter((r) => r.exclude_from_totals).map((r) => r.table)
  );
  const activeMetas = metas.filter((m) => !excludedSet.has(m.name));
  const activeNames = activeMetas.map((m) => m.name);

  // Pre-resolve college & city canonical names
  const hasCollege = activeNames.some((n) =>
    (schema.tables[n] ?? []).some((c) => c.semantic_role === "college")
  );
  const orgRawToCanon = new Map<string, string>();
  let orgUnreviewedCount = 0;
  if (hasCollege) {
    const { counts, usnsByVal } = extractCollegeAndUsnData(tables, schema, activeNames);
    if (counts.size > 0) {
      const resolved = resolveOrganizations(counts, usnsByVal, aliasesYaml);
      orgUnreviewedCount = resolved.summary.unreviewed_count;
      for (const item of resolved.items) {
        orgRawToCanon.set(item.original, item.canonical);
      }
    }
  }

  const hasCity = activeNames.some((n) =>
    (schema.tables[n] ?? []).some((c) => c.semantic_role === "city")
  );
  const cityRawToCanon = new Map<string, string>();
  let cityUnreviewedCount = 0;
  if (hasCity) {
    const cityCounts = extractCityData(tables, schema, activeNames);
    if (cityCounts.size > 0) {
      const resolvedCities = resolveCities(cityCounts, cityAliasesYaml);
      cityUnreviewedCount = resolvedCities.summary.unreviewed_count;
      for (const item of resolvedCities.items) {
        cityRawToCanon.set(item.original, item.canonical);
      }
    }
  }

  const tableSummaries: OverviewResponse["table_summaries"] = [];
  let activeTotalRows = 0;
  let activeTotalCols = 0;
  let activeMissingCells = 0;
  let activeDuplicateRows = 0;

  for (const meta of metas) {
    const dt = tables[meta.name];
    if (!dt) continue;
    const colsSchema = schema.tables[meta.name] ?? [];
    const missingCells = colsSchema.reduce((acc, c) => acc + c.missing_count, 0);
    const totalCells = dt.rows.length * Math.max(1, dt.columns.length);
    const missingPct = totalCells > 0 ? Number(((missingCells / totalCells) * 100).toFixed(2)) : 0;
    const dups = countDuplicateRows(dt);
    const isExcluded = excludedSet.has(meta.name);

    if (!isExcluded) {
      activeTotalRows += dt.rows.length;
      activeTotalCols += dt.columns.length;
      activeMissingCells += missingCells;
      activeDuplicateRows += dups;
    }

    tableSummaries.push({
      table: meta.name,
      row_count: dt.rows.length,
      column_count: dt.columns.length,
      missing_cells: missingCells,
      missing_pct: missingPct,
      duplicate_rows: dups,
      excluded_rollup: isExcluded,
    });
  }

  const activeTotalCells = activeNames.reduce((acc, n) => {
    const dt = tables[n];
    return acc + (dt ? dt.rows.length * dt.columns.length : 0);
  }, 0);

  const missingColumns: OverviewResponse["missing_columns"] = [];
  const numericDistributions: OverviewResponse["numeric_distributions"] = [];
  const timeTrends: OverviewResponse["time_trends"] = [];
  const topCategories: OverviewResponse["top_categories"] = [];

  for (const tname of activeNames) {
    const dt = tables[tname];
    if (!dt) continue;
    const colsSchema = schema.tables[tname] ?? [];

    for (const colSchema of colsSchema) {
      if (colSchema.missing_count > 0) {
        missingColumns.push({
          table: tname,
          column: colSchema.column,
          missing_count: colSchema.missing_count,
          missing_pct: colSchema.missing_pct,
          type: colSchema.type,
        });
      }

      if (colSchema.type === "number") {
        const nums: number[] = [];
        for (const row of dt.rows) {
          const n = toFloat(row[colSchema.column]);
          if (n !== null) nums.push(n);
        }
        if (nums.length >= 2) {
          const sorted = [...nums].sort((a, b) => a - b);
          const sum = nums.reduce((a, b) => a + b, 0);
          const min = sorted[0];
          const max = sorted[sorted.length - 1];
          const mean = sum / nums.length;
          const median = medianOfSorted(sorted);
          numericDistributions.push({
            table: tname,
            column: colSchema.column,
            count: nums.length,
            min: Number(min.toFixed(2)),
            max: Number(max.toFixed(2)),
            mean: Number(mean.toFixed(2)),
            median: Number(median.toFixed(2)),
            histogram: buildHistogram(nums, 8),
          });
        }
      } else if (colSchema.type === "date") {
        const dates: Date[] = [];
        for (const row of dt.rows) {
          const d = parseDateValue(row[colSchema.column], Boolean(dt.meta.dayfirst));
          if (d) dates.push(d);
        }
        if (dates.length >= 2) {
          dates.sort((a, b) => a.getTime() - b.getTime());
          const minDate = dates[0];
          const maxDate = dates[dates.length - 1];
          const spanDays = (maxDate.getTime() - minDate.getTime()) / (1000 * 60 * 60 * 24);
          const granularity = spanDays > 60 ? "month" : "day";

          const buckets = new Map<string, number>();
          for (const d of dates) {
            const p = granularity === "month" ? formatMonthPeriod(d) : formatIsoDateOnly(d);
            buckets.set(p, (buckets.get(p) ?? 0) + 1);
          }

          timeTrends.push({
            table: tname,
            column: colSchema.column,
            granularity,
            min_date: formatIsoDateOnly(minDate),
            max_date: formatIsoDateOnly(maxDate),
            total_records: dates.length,
            series: Array.from(buckets.entries())
              .sort((a, b) => a[0].localeCompare(b[0]))
              .map(([period, count]) => ({ period, count })),
          });
        }
      } else if (
        colSchema.type === "category" ||
        colSchema.semantic_role === "college" ||
        colSchema.semantic_role === "city"
      ) {
        if (colSchema.mask_by_default) continue;
        const valCounts = new Map<string, number>();
        const isCollege = colSchema.semantic_role === "college";
        const isCity = colSchema.semantic_role === "city";

        for (const row of dt.rows) {
          const raw = row[colSchema.column];
          if (raw === null || raw === undefined) continue;
          const s = String(raw).trim();
          if (!s) continue;

          if (isCollege) {
            const norg = normalizeOrgName(s);
            if (norg.isInvalid) continue;
            const canon = orgRawToCanon.get(s) ?? s;
            valCounts.set(canon, (valCounts.get(canon) ?? 0) + 1);
          } else if (isCity) {
            const nc = normalizeCityName(s);
            if (nc.isInvalid) continue;
            const canon = cityRawToCanon.get(s) ?? s;
            valCounts.set(canon, (valCounts.get(canon) ?? 0) + 1);
          } else {
            const safeLabel = String(applyColumnMask(s, colSchema, colSchema.column) ?? s);
            valCounts.set(safeLabel, (valCounts.get(safeLabel) ?? 0) + 1);
          }
        }

        if (valCounts.size > 0) {
          topCategories.push({
            table: tname,
            column: colSchema.column,
            unique_count: valCounts.size,
            ...(isCollege ? { unreviewed_count: orgUnreviewedCount } : {}),
            ...(isCity ? { unreviewed_count: cityUnreviewedCount } : {}),
            values: Array.from(valCounts.entries())
              .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
              .slice(0, 8)
              .map(([label, count]) => ({ label, count })),
          });
        }
      }
    }
  }

  missingColumns.sort((a, b) => b.missing_pct - a.missing_pct || b.missing_count - a.missing_count);

  return {
    scope: includeRollups ? "all_tables" : "active_tables",
    excluded_rollups: Array.from(excludedSet).sort(),
    kpis: {
      active_table_count: activeMetas.length,
      total_table_count: metas.length,
      total_rows: activeTotalRows,
      total_columns: activeTotalCols,
      missing_cells: activeMissingCells,
      missing_pct:
        activeTotalCells > 0 ? Number(((activeMissingCells / activeTotalCells) * 100).toFixed(2)) : 0,
      duplicate_rows: activeDuplicateRows,
    },
    table_summaries: tableSummaries,
    missing_columns: missingColumns.slice(0, 15),
    numeric_distributions: numericDistributions.slice(0, 8),
    time_trends: timeTrends.slice(0, 6),
    top_categories: topCategories.slice(0, 10),
  };
}

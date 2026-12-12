"use client";

import { useState } from "react";
import { GitMerge, Link2, Plus, RotateCcw, ShieldAlert, Trash2 } from "lucide-react";
import type { ColumnClass, SchemaResponse, TableSummary } from "@/lib/types";

const COLUMN_CLASSES: Array<{ value: ColumnClass; label: string; badge: string }> = [
  { value: "id", label: "ID", badge: "bg-violet-50 text-violet-700 border-violet-200" },
  { value: "date", label: "Date", badge: "bg-amber-50 text-amber-700 border-amber-200" },
  { value: "category", label: "Category", badge: "bg-sky-50 text-sky-700 border-sky-200" },
  { value: "number", label: "Number", badge: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  { value: "text", label: "Text", badge: "bg-slate-100 text-slate-700 border-slate-200" },
  {
    value: "personal_data",
    label: "Personal Data",
    badge: "bg-rose-50 text-rose-700 border-rose-200",
  },
];

interface SchemaInspectorProps {
  tables: TableSummary[];
  schema: SchemaResponse;
  isSaving: boolean;
  onColumnTypeChange: (table: string, column: string, type: ColumnClass) => Promise<void>;
  onMaskToggle: (table: string, column: string, mask: boolean) => Promise<void>;
  onRollupToggle: (table: string, exclude: boolean) => Promise<void>;
  onAddRelationship: (rel: {
    from_table: string;
    from_column: string;
    to_table: string;
    to_column: string;
    type: "foreign_key" | "shared_entity";
  }) => Promise<void>;
  onIgnoreRelationship: (relId: string) => Promise<void>;
  onReset: () => Promise<void>;
}

export function SchemaInspector({
  tables,
  schema,
  isSaving,
  onColumnTypeChange,
  onMaskToggle,
  onRollupToggle,
  onAddRelationship,
  onIgnoreRelationship,
  onReset,
}: SchemaInspectorProps) {
  const [selectedTable, setSelectedTable] = useState<string>(tables[0]?.name ?? "");
  const [fromTable, setFromTable] = useState<string>(tables[0]?.name ?? "");
  const [fromCol, setFromCol] = useState<string>(tables[0]?.columns[0] ?? "");
  const [toTable, setToTable] = useState<string>(tables[1]?.name ?? tables[0]?.name ?? "");
  const [toCol, setToCol] = useState<string>(
    (tables[1]?.columns[0] ?? tables[0]?.columns[0]) || ""
  );

  const activeTable = selectedTable && schema.tables[selectedTable] ? selectedTable : tables[0]?.name;
  const cols = activeTable ? schema.tables[activeTable] ?? [] : [];

  const getColsFor = (tname: string) => tables.find((t) => t.name === tname)?.columns ?? [];

  return (
    <div className="space-y-6">
      {schema.rollup_tables.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-950">
                <GitMerge className="h-4 w-4 text-amber-700" />
                Rollup / Subset Tables Detected
              </h3>
              <p className="mt-0.5 text-xs text-amber-800">
                These tables overlap heavily with other tables and are excluded from aggregate totals by default to prevent double-counting.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              {schema.rollup_tables.map((r) => (
                <label
                  key={r.table}
                  className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={r.exclude_from_totals}
                    disabled={isSaving}
                    onChange={(e) => void onRollupToggle(r.table, e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    Exclude <strong>{r.table}</strong> ({r.coverage_pct}% overlap)
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Detected Column Schema</h2>
            <p className="text-sm text-slate-500">
              Review automatic classifications and adjust any column type or PII masking rule.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label="Select table"
              value={activeTable}
              onChange={(e) => setSelectedTable(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800"
            >
              {tables.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.object_type === "view" ? "[View] " : ""}
                  {t.name} ({t.row_count} rows)
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void onReset()}
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Overrides
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2.5 pr-4">Column</th>
                <th className="py-2.5 pr-4">Classification</th>
                <th className="py-2.5 pr-4">Semantic Hint</th>
                <th className="py-2.5 pr-4">Missing</th>
                <th className="py-2.5 pr-4">Unique</th>
                <th className="py-2.5">Mask PII</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cols.map((col) => {
                const badge =
                  COLUMN_CLASSES.find((c) => c.value === col.type)?.badge ??
                  "bg-slate-100 text-slate-700 border-slate-200";
                return (
                  <tr key={col.column} className="hover:bg-slate-50/70">
                    <td className="py-3 pr-4 font-medium text-slate-900">
                      <div className="flex items-center gap-2">
                        <span>{col.column}</span>
                        {col.is_primary_key && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                            PK ({col.key_source ?? "declared"})
                          </span>
                        )}
                        {col.overridden && (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                            edited
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <select
                        aria-label={`Classification for ${col.column}`}
                        value={col.type}
                        disabled={isSaving}
                        onChange={(e) =>
                          void onColumnTypeChange(
                            activeTable,
                            col.column,
                            e.target.value as ColumnClass
                          )
                        }
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium ${badge}`}
                      >
                        {COLUMN_CLASSES.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-600">
                      {col.semantic_role ? (
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px]">
                          {col.semantic_role}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-600">
                      {col.missing_count.toLocaleString()} ({col.missing_pct}%)
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-600">
                      {col.unique_count.toLocaleString()}
                    </td>
                    <td className="py-3">
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={col.mask_by_default}
                          disabled={isSaving}
                          onChange={(e) =>
                            void onMaskToggle(activeTable, col.column, e.target.checked)
                          }
                          className="rounded border-slate-300 text-indigo-600"
                        />
                        {col.mask_by_default ? (
                          <span className="inline-flex items-center gap-1 text-rose-700">
                            <ShieldAlert className="h-3.5 w-3.5" /> Masked
                          </span>
                        ) : (
                          <span>Visible</span>
                        )}
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Link2 className="h-4 w-4 text-indigo-600" />
              Table Relationships ({schema.relationships.length})
              {schema.relationship_source && (
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  {schema.relationship_source === "declared"
                    ? "from database metadata"
                    : "inferred"}
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-500">
              Declared database foreign keys take precedence; inference runs only when none are declared.
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-2.5">
          {schema.relationships.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500">
              No multi-table relationships detected yet. Add one below if needed.
            </p>
          ) : (
            schema.relationships.map((rel) => (
              <div
                key={rel.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3"
              >
                <div className="text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold uppercase text-indigo-700">
                      {rel.type.replace("_", " ")}
                    </span>
                    {rel.source && (
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          rel.source === "declared"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {rel.source}
                      </span>
                    )}
                    <span className="font-medium text-slate-900">
                      {rel.from_table}.{rel.from_column} → {rel.to_table}.{rel.to_column}
                    </span>
                    <span className="text-xs text-slate-500">
                      ({Math.round(rel.confidence * 100)}% confidence)
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{rel.description}</p>
                </div>
                <button
                  type="button"
                  title="Remove relationship"
                  onClick={() => void onIgnoreRelationship(rel.id)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))
          )}
        </div>

        {tables.length >= 2 && (
          <div className="mt-5 border-t border-slate-200 pt-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Add Custom Relationship
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={fromTable}
                onChange={(e) => {
                  const t = e.target.value;
                  setFromTable(t);
                  setFromCol(getColsFor(t)[0] ?? "");
                }}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select
                value={fromCol}
                onChange={(e) => setFromCol(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {getColsFor(fromTable).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-400">→</span>
              <select
                value={toTable}
                onChange={(e) => {
                  const t = e.target.value;
                  setToTable(t);
                  setToCol(getColsFor(t)[0] ?? "");
                }}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {tables.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select
                value={toCol}
                onChange={(e) => setToCol(e.target.value)}
                className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
              >
                {getColsFor(toTable).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={isSaving || !fromCol || !toCol}
                onClick={() =>
                  void onAddRelationship({
                    from_table: fromTable,
                    from_column: fromCol,
                    to_table: toTable,
                    to_column: toCol,
                    type: "foreign_key",
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Link
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

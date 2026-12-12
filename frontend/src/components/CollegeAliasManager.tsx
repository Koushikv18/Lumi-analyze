"use client";

import { useState } from "react";
import { Check, GitMerge, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type { CollegeAliasResponse } from "@/lib/types";

interface CollegeAliasManagerProps {
  aliasData: CollegeAliasResponse;
  isSaving: boolean;
  onConfirmMerge: (aliases: Record<string, string>) => Promise<void>;
  onDismissSuggestion: (id: string) => Promise<void>;
  onRemoveVariant: (variant: string) => Promise<void>;
  onReset: () => Promise<void>;
}

export function CollegeAliasManager({
  aliasData,
  isSaving,
  onConfirmMerge,
  onDismissSuggestion,
  onRemoveVariant,
  onReset,
}: CollegeAliasManagerProps) {
  const [canonicalEdits, setCanonicalEdits] = useState<Record<string, string>>({});
  const [customVariant, setCustomVariant] = useState<string>("");
  const [customCanonical, setCustomCanonical] = useState<string>("");

  const confirmedEntries = Object.entries(aliasData.confirmed_aliases);

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <GitMerge className="h-4 w-4 text-indigo-600" />
            College Name Alias Mapping
          </h3>
          <p className="text-xs text-slate-500">
            Suggested merges are detected automatically from casing, acronyms, and spelling similarity. Confirm or add custom aliases to merge counts.
          </p>
        </div>
        {confirmedEntries.length > 0 && (
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void onReset()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Reset Aliases
          </button>
        )}
      </div>

      {/* Suggested Merges */}
      {aliasData.suggested_merges.length > 0 && (
        <div className="space-y-2.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Suggested Merges ({aliasData.suggested_merges.length})
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            {aliasData.suggested_merges.slice(0, 6).map((s) => {
              const targetCanonical = canonicalEdits[s.id] ?? s.canonical;
              return (
                <div
                  key={s.id}
                  className="rounded-xl border border-amber-200 bg-amber-50/50 p-3 text-xs space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                      {s.reason} · {s.total_count.toLocaleString()} rows
                    </span>
                    <button
                      type="button"
                      title="Dismiss suggestion"
                      disabled={isSaving}
                      onClick={() => void onDismissSuggestion(s.id)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {s.variants.map((v) => (
                      <span
                        key={v.value}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                      >
                        {v.value} ({v.count})
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      aria-label={`Canonical name for ${s.canonical}`}
                      value={targetCanonical}
                      onChange={(e) =>
                        setCanonicalEdits((prev) => ({ ...prev, [s.id]: e.target.value }))
                      }
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={isSaving || !targetCanonical.trim()}
                      onClick={() => {
                        const mapping: Record<string, string> = {};
                        const finalName = targetCanonical.trim();
                        for (const v of s.variants) {
                          if (v.value !== finalName) {
                            mapping[v.value] = finalName;
                          }
                        }
                        void onConfirmMerge(mapping);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" /> Confirm
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Custom Alias Add */}
      <div className="border-t border-slate-100 pt-3">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          Add Custom Alias Mapping
        </p>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Variant college name"
            value={customVariant}
            onChange={(e) => setCustomVariant(e.target.value)}
            className="max-w-xs rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
          >
            <option value="">Select variant...</option>
            {aliasData.all_values.map((v) => (
              <option key={v.value} value={v.value}>
                {v.value} ({v.count})
              </option>
            ))}
          </select>
          <span className="text-slate-400">→</span>
          <input
            type="text"
            aria-label="Canonical college name"
            value={customCanonical}
            onChange={(e) => setCustomCanonical(e.target.value)}
            placeholder="Canonical name (e.g. RNSIT)"
            className="min-w-48 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={isSaving || !customVariant || !customCanonical.trim()}
            onClick={async () => {
              await onConfirmMerge({ [customVariant]: customCanonical.trim() });
              setCustomVariant("");
              setCustomCanonical("");
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Map Alias
          </button>
        </div>
      </div>

      {/* Confirmed Mappings */}
      {confirmedEntries.length > 0 && (
        <div className="border-t border-slate-100 pt-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
            Confirmed Aliases ({confirmedEntries.length})
          </p>
          <div className="flex flex-wrap gap-2">
            {confirmedEntries.map(([variant, canonical]) => (
              <span
                key={variant}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs text-indigo-900"
              >
                <span>
                  {variant} → <strong>{canonical}</strong>
                </span>
                <button
                  type="button"
                  title="Remove alias"
                  disabled={isSaving}
                  onClick={() => void onRemoveVariant(variant)}
                  className="text-indigo-500 hover:text-rose-600"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

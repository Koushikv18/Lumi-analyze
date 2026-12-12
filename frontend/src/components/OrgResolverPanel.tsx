"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  Edit3,
  FileCode2,
  GitMerge,
  RotateCcw,
  Scissors,
  Search,
  Undo2,
  X,
} from "lucide-react";
import { parseAliasesYaml } from "@/lib/engine/orgResolver";
import { loadStoredAliasesYaml } from "@/lib/storage";
import type { OrgResolvedItem, OrgResolverResponse } from "@/lib/types";

interface OrgResolverPanelProps {
  resolver: OrgResolverResponse;
  isSaving: boolean;
  onDecision: (payload: {
    action: "accept" | "reject" | "rename" | "split" | "undo" | "reset";
    original?: string;
    canonical?: string;
  }) => Promise<void>;
  onYamlSaved: (yamlText: string) => Promise<void>;
}

export function OrgResolverPanel({
  resolver,
  isSaving,
  onDecision,
  onYamlSaved,
}: OrgResolverPanelProps) {
  const [renameInputs, setRenameInputs] = useState<Record<string, string>>({});
  const [filterTier, setFilterTier] = useState<"all" | "review" | "high" | "low">("all");
  const [search, setSearch] = useState<string>("");
  const [yamlOpen, setYamlOpen] = useState<boolean>(false);
  const [yamlText, setYamlText] = useState<string>("");
  const [yamlError, setYamlError] = useState<string | null>(null);

  const reviewItems = resolver.items.filter((item) => !item.reviewed);
  const filteredItems = resolver.items.filter((item) => {
    if (filterTier === "review" && item.reviewed) return false;
    if (filterTier === "high" && item.tier !== "high") return false;
    if (filterTier === "low" && item.tier !== "low") return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        item.display_original.toLowerCase().includes(q) ||
        item.canonical.toLowerCase().includes(q) ||
        (item.suggested_canonical ?? "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const openYamlEditor = () => {
    setYamlError(null);
    try {
      setYamlText(loadStoredAliasesYaml());
      setYamlOpen(true);
    } catch (err) {
      setYamlError(err instanceof Error ? err.message : "Failed to load aliases.yaml");
    }
  };

  const handleSaveYaml = async () => {
    setYamlError(null);
    try {
      parseAliasesYaml(yamlText);
      setYamlOpen(false);
      await onYamlSaved(yamlText);
    } catch (err) {
      setYamlError(err instanceof Error ? err.message : "Invalid YAML");
    }
  };

  const getRenameVal = (item: OrgResolvedItem) =>
    renameInputs[item.original] ?? item.suggested_canonical ?? item.canonical;

  return (
    <div className="space-y-6">
      {/* Summary Header */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
              <GitMerge className="h-5 w-5 text-indigo-600" />
              Organization &amp; College Resolver
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              5-stage pipeline: Normalize → aliases.yaml → Acronyms → Guarded Fuzzy → USN Evidence. Decisions persist across uploads.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void openYamlEditor()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Edit aliases.yaml
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void onDecision({ action: "reset" })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Saved Decisions
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-4 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <span className="text-slate-500">Distinct Raw Values</span>
            <p className="mt-1 text-xl font-bold text-slate-900">
              {resolver.summary.distinct_raw.toLocaleString()}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <span className="text-slate-500">Resolved Canonical Orgs</span>
            <p className="mt-1 text-xl font-bold text-indigo-700">
              {resolver.summary.distinct_canonical.toLocaleString()}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <span className="text-slate-500">Auto-Merged Variants</span>
            <p className="mt-1 text-xl font-bold text-emerald-700">
              {resolver.summary.auto_merged_variants.toLocaleString()}
            </p>
          </div>
          <div
            className={`rounded-xl border p-3 ${
              resolver.summary.unreviewed_count > 0
                ? "border-amber-300 bg-amber-50"
                : "border-emerald-200 bg-emerald-50"
            }`}
          >
            <span className="text-slate-600">Unreviewed (Medium)</span>
            <p className="mt-1 text-xl font-bold text-amber-900">
              {resolver.summary.unreviewed_count.toLocaleString()}
            </p>
          </div>
        </div>
      </div>

      {/* Editable aliases.yaml drawer */}
      {yamlOpen && (
        <div className="rounded-2xl border border-indigo-200 bg-white p-5 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Edit aliases.yaml</h3>
            <button
              type="button"
              onClick={() => setYamlOpen(false)}
              className="text-slate-400 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea
            value={yamlText}
            onChange={(e) => setYamlText(e.target.value)}
            rows={14}
            className="w-full rounded-xl border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
          />
          {yamlError && <p className="text-xs text-rose-600">{yamlError}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setYamlOpen(false)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleSaveYaml()}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
            >
              Save aliases.yaml &amp; Re-resolve
            </button>
          </div>
        </div>
      )}

      {/* Medium Confidence Review Queue */}
      {reviewItems.length > 0 && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h3 className="text-sm font-semibold text-amber-950">
              Needs Review ({reviewItems.length} medium-confidence / ambiguous values)
            </h3>
          </div>
          <div className="space-y-2.5">
            {reviewItems.map((item) => {
              const target = getRenameVal(item);
              return (
                <div
                  key={item.original}
                  className="rounded-xl border border-amber-200 bg-white p-3.5 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {item.display_original}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                        {item.row_count} row(s)
                      </span>
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                        {Math.round(item.confidence * 100)}% · {item.reason}
                      </span>
                      {item.usn_evidence && (
                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-800">
                          USN {item.usn_evidence.dominant_code} ({item.usn_evidence.code_count}/
                          {item.usn_evidence.total_with_usn})
                        </span>
                      )}
                    </div>
                  </div>

                  {item.candidates && item.candidates.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-slate-500">Candidates:</span>
                      {item.candidates.map((cand) => (
                        <button
                          key={cand}
                          type="button"
                          onClick={() =>
                            setRenameInputs((prev) => ({ ...prev, [item.original]: cand }))
                          }
                          className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] text-indigo-800 hover:bg-indigo-100"
                        >
                          {cand}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={target}
                      onChange={(e) =>
                        setRenameInputs((prev) => ({
                          ...prev,
                          [item.original]: e.target.value,
                        }))
                      }
                      placeholder="Canonical name..."
                      className="min-w-60 flex-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={isSaving || !target.trim()}
                      onClick={() =>
                        void onDecision({
                          action: "accept",
                          original: item.original,
                          canonical: target.trim(),
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" /> Accept
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() =>
                        void onDecision({
                          action: "reject",
                          original: item.original,
                          canonical: item.suggested_canonical ?? undefined,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                    <button
                      type="button"
                      disabled={isSaving || !target.trim()}
                      onClick={() =>
                        void onDecision({
                          action: "rename",
                          original: item.original,
                          canonical: target.trim(),
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Edit3 className="h-3.5 w-3.5" /> Rename
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() =>
                        void onDecision({
                          action: "split",
                          original: item.original,
                          canonical: item.suggested_canonical ?? item.canonical,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      <Scissors className="h-3.5 w-3.5" /> Split
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* All Values Resolution Table (Every merge is undoable/splittable) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-slate-900">
            All Resolved Values ({filteredItems.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="absolute left-2.5 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter organizations..."
                className="rounded-lg border border-slate-300 py-1 pl-8 pr-3 text-xs"
              />
            </div>
            <select
              value={filterTier}
              onChange={(e) => setFilterTier(e.target.value as typeof filterTier)}
              className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
            >
              <option value="all">All Tiers</option>
              <option value="review">Unreviewed ({reviewItems.length})</option>
              <option value="high">High Confidence</option>
              <option value="low">Low / Distinct</option>
            </select>
          </div>
        </div>

        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="py-2 pr-3">Original Value</th>
                <th className="py-2 pr-3">Canonical Name</th>
                <th className="py-2 pr-3">Rows</th>
                <th className="py-2 pr-3">Confidence &amp; Reason</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.slice(0, 200).map((item) => {
                const isMerged = item.canonical !== item.display_original;
                return (
                  <tr key={item.original} className="hover:bg-slate-50/70">
                    <td className="py-2 pr-3 font-medium text-slate-800">
                      {item.display_original}
                      {item.city && (
                        <span className="ml-1.5 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500">
                          {item.city}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-indigo-900 font-medium">{item.canonical}</td>
                    <td className="py-2 pr-3 text-slate-600">{item.row_count}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          item.tier === "high"
                            ? "bg-emerald-50 text-emerald-700"
                            : item.tier === "medium"
                              ? "bg-amber-50 text-amber-800"
                              : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {item.tier} {Math.round(item.confidence * 100)}%
                      </span>
                      <span className="text-slate-500">{item.reason}</span>
                    </td>
                    <td className="py-2 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        {isMerged && (
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() =>
                              void onDecision({
                                action: "split",
                                original: item.original,
                                canonical: item.canonical,
                              })
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Scissors className="h-3 w-3" /> Split
                          </button>
                        )}
                        {item.stage === "user_decision" && (
                          <button
                            type="button"
                            disabled={isSaving}
                            onClick={() =>
                              void onDecision({ action: "undo", original: item.original })
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-100"
                          >
                            <Undo2 className="h-3 w-3" /> Undo
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

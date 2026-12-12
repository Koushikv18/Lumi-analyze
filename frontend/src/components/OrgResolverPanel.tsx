"use client";

import { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  FileCode2,
  HelpCircle,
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

interface CollegeGroup {
  college: string;
  totalRegistrations: number;
  spellings: OrgResolvedItem[];
  hasUnreviewed: boolean;
}

export function OrgResolverPanel({
  resolver,
  isSaving,
  onDecision,
  onYamlSaved,
}: OrgResolverPanelProps) {
  const [search, setSearch] = useState("");
  const [expandedColleges, setExpandedColleges] = useState<Record<string, boolean>>({});
  const [renameInputs, setRenameInputs] = useState<Record<string, string>>({});
  const [yamlOpen, setYamlOpen] = useState(false);
  const [yamlText, setYamlText] = useState("");
  const [yamlError, setYamlError] = useState<string | null>(null);

  // Uncertain queue: items awaiting user confirmation
  const reviewQueue = useMemo(
    () => resolver.items.filter((i) => !i.reviewed),
    [resolver.items]
  );

  // Group valid organizations into one row per final college with expandable raw spellings
  const collegeGroups = useMemo(() => {
    const map = new Map<string, CollegeGroup>();
    const blankItems: OrgResolvedItem[] = [];

    for (const item of resolver.items) {
      const isBlankOrInvalid =
        item.stage === "normalize" && item.confidence === 0;
      if (isBlankOrInvalid) {
        blankItems.push(item);
        continue;
      }
      const key = item.canonical;
      const existing = map.get(key);
      if (existing) {
        existing.totalRegistrations += item.row_count;
        existing.spellings.push(item);
        if (!item.reviewed) existing.hasUnreviewed = true;
      } else {
        map.set(key, {
          college: key,
          totalRegistrations: item.row_count,
          spellings: [item],
          hasUnreviewed: !item.reviewed,
        });
      }
    }

    const sorted = Array.from(map.values()).sort(
      (a, b) => b.totalRegistrations - a.totalRegistrations || a.college.localeCompare(b.college)
    );
    return { groups: sorted, blankItems };
  }, [resolver.items]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return collegeGroups.groups;
    return collegeGroups.groups.filter(
      (g) =>
        g.college.toLowerCase().includes(q) ||
        g.spellings.some((s) => s.display_original.toLowerCase().includes(q))
    );
  }, [collegeGroups.groups, search]);

  if (!resolver.has_org_column) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <h2 className="text-base font-semibold text-slate-900">No college column detected</h2>
        <p className="mt-1.5 text-sm text-slate-500">
          This file does not appear to contain a college or organization column.
        </p>
      </div>
    );
  }

  const toggleExpand = (college: string) => {
    setExpandedColleges((prev) => ({ ...prev, [college]: !prev[college] }));
  };

  const openYamlEditor = () => {
    setYamlError(null);
    setYamlText(loadStoredAliasesYaml());
    setYamlOpen(true);
  };

  const handleSaveYaml = async () => {
    setYamlError(null);
    try {
      parseAliasesYaml(yamlText);
      setYamlOpen(false);
      await onYamlSaved(yamlText);
    } catch (err) {
      setYamlError(err instanceof Error ? err.message : "Invalid alias rules format");
    }
  };

  const validRawCount =
    resolver.summary.distinct_valid_raw ??
    collegeGroups.groups.reduce((acc, g) => acc + g.spellings.length, 0);

  return (
    <div className="space-y-5">
      {/* Top Plain Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Colleges</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {resolver.summary.distinct_canonical.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500">final organizations</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Raw spellings</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {validRawCount.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500">distinct valid names</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Auto-merged spellings</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-indigo-600">
            {resolver.summary.auto_merged_variants.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500">combined into final list</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium text-slate-500">Needs confirmation</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
            {reviewQueue.length.toLocaleString()}
          </p>
          <p className="text-xs text-slate-500">uncertain spellings</p>
        </div>
      </div>

      {/* Short "Same college?" Review Queue */}
      {reviewQueue.length > 0 && (
        <section
          aria-label="Uncertain college spellings"
          className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5"
        >
          <div className="mb-3 flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">Same college?</h2>
            <span className="text-xs text-slate-600">
              Confirm {reviewQueue.length === 1 ? "this uncertain spelling" : `these ${reviewQueue.length} uncertain spellings`} before sharing final counts.
            </span>
          </div>

          <div className="space-y-3">
            {reviewQueue.map((item) => {
              const target =
                renameInputs[item.original] ??
                item.suggested_canonical ??
                item.candidates?.[0] ??
                "";

              return (
                <div
                  key={item.original}
                  className="flex flex-col gap-3 rounded-lg border border-slate-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">
                        {item.display_original}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs tabular-nums text-slate-600">
                        {item.row_count.toLocaleString()} registrations
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      <span className="font-medium text-slate-800">Why?</span> {item.reason}
                    </p>
                    {item.candidates && item.candidates.length > 1 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {item.candidates.map((cand) => (
                          <button
                            key={cand}
                            type="button"
                            onClick={() =>
                              setRenameInputs((prev) => ({ ...prev, [item.original]: cand }))
                            }
                            className={`rounded-md border px-2 py-0.5 text-xs ${
                              target === cand
                                ? "border-indigo-500 bg-indigo-50 font-semibold text-indigo-700"
                                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                            }`}
                          >
                            {cand}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      aria-label={`College name for ${item.display_original}`}
                      value={target}
                      placeholder="Enter college name..."
                      onChange={(e) =>
                        setRenameInputs((prev) => ({
                          ...prev,
                          [item.original]: e.target.value,
                        }))
                      }
                      className="w-56 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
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
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Yes, same
                    </button>
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() =>
                        void onDecision({
                          action: "reject",
                          original: item.original,
                          canonical: target.trim() || undefined,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Keep separate
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Search & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter colleges or spellings..."
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-9 text-sm text-slate-900"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={openYamlEditor}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <FileCode2 className="h-3.5 w-3.5" />
            Edit alias list
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void onDecision({ action: "reset" })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset choices
          </button>
        </div>
      </div>

      {yamlOpen && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="mb-2 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Saved college alias list</h3>
              <p className="text-xs text-slate-500">
                Saved only in your browser for future files (participant rows are never stored).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setYamlOpen(false)}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea
            value={yamlText}
            onChange={(e) => setYamlText(e.target.value)}
            rows={10}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 p-3 font-mono text-xs text-slate-800"
          />
          {yamlError && <p className="mt-1.5 text-xs text-rose-600">{yamlError}</p>}
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setYamlOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void handleSaveYaml()}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Save &amp; re-check
            </button>
          </div>
        </div>
      )}

      {/* One Row Per College Table with Expandable Spellings */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4 pl-4">College</th>
                <th className="py-2.5 pr-4 text-right">Registrations</th>
                <th className="py-2.5 pr-4 text-right">Spellings</th>
                <th className="hidden py-2.5 pr-4 sm:table-cell">Why?</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredGroups.map((group) => {
                const isExpanded = Boolean(expandedColleges[group.college]);
                const summaryWhy =
                  group.spellings.length === 1
                    ? group.spellings[0].reason
                    : `${group.spellings.length} matching spellings combined`;

                return (
                  <GroupRow
                    key={group.college}
                    group={group}
                    isExpanded={isExpanded}
                    onToggle={() => toggleExpand(group.college)}
                    isSaving={isSaving}
                    renameInputs={renameInputs}
                    setRenameInputs={setRenameInputs}
                    onDecision={onDecision}
                    summaryWhy={summaryWhy}
                  />
                );
              })}
            </tbody>
          </table>
        </div>

        {collegeGroups.blankItems.length > 0 && (
          <div className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
            Skipped invalid or blank entries:{" "}
            {collegeGroups.blankItems
              .map((b) => `${b.display_original || "(Blank)"} (${b.row_count})`)
              .join(", ")}
          </div>
        )}
      </section>
    </div>
  );
}

function GroupRow({
  group,
  isExpanded,
  onToggle,
  isSaving,
  renameInputs,
  setRenameInputs,
  onDecision,
  summaryWhy,
}: {
  group: CollegeGroup;
  isExpanded: boolean;
  onToggle: () => void;
  isSaving: boolean;
  renameInputs: Record<string, string>;
  setRenameInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  onDecision: OrgResolverPanelProps["onDecision"];
  summaryWhy: string;
}) {
  return (
    <>
      <tr
        onClick={onToggle}
        className="cursor-pointer transition hover:bg-slate-50"
      >
        <td className="py-3 pr-4 pl-4 font-medium text-slate-900">
          <div className="flex items-start gap-2">
            {isExpanded ? (
              <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
            ) : (
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span>{group.college}</span>
                {group.hasUnreviewed && (
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                    Needs review
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs font-normal text-slate-500 sm:hidden">
                Why? {summaryWhy}
              </p>
            </div>
          </div>
        </td>
        <td className="py-3 pr-4 text-right font-semibold tabular-nums text-slate-900">
          {group.totalRegistrations.toLocaleString()}
        </td>
        <td className="py-3 pr-4 text-right tabular-nums text-slate-600">
          {group.spellings.length}
        </td>
        <td className="hidden py-3 pr-4 text-xs text-slate-600 sm:table-cell">{summaryWhy}</td>
      </tr>

      {isExpanded && (
        <tr className="bg-slate-50/80">
          <td colSpan={4} className="px-6 py-3">
            <div className="space-y-2 border-l-2 border-indigo-200 pl-4">
              {group.spellings.map((sp) => {
                const draftName = renameInputs[sp.original] ?? group.college;
                return (
                  <div
                    key={sp.original}
                    className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <span className="font-semibold text-slate-900">{sp.display_original}</span>
                      <span className="ml-2 text-slate-500">
                        ({sp.row_count.toLocaleString()} rows)
                      </span>
                      <p className="mt-0.5 text-slate-600">
                        <span className="font-medium text-slate-700">Why?</span> {sp.reason}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        type="text"
                        aria-label={`Rename ${sp.display_original}`}
                        value={draftName}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          setRenameInputs((prev) => ({
                            ...prev,
                            [sp.original]: e.target.value,
                          }))
                        }
                        className="w-44 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                      />
                      <button
                        type="button"
                        disabled={isSaving || !draftName.trim() || draftName.trim() === group.college}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onDecision({
                            action: "rename",
                            original: sp.original,
                            canonical: draftName.trim(),
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                      >
                        <Edit3 className="h-3 w-3" />
                        Rename
                      </button>
                      {sp.canonical !== sp.display_original && (
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDecision({
                              action: "split",
                              original: sp.original,
                              canonical: group.college,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        >
                          <Scissors className="h-3 w-3" />
                          Keep separate
                        </button>
                      )}
                      {sp.stage === "user_decision" && (
                        <button
                          type="button"
                          disabled={isSaving}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDecision({ action: "undo", original: sp.original });
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                        >
                          <Undo2 className="h-3 w-3" />
                          Undo
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

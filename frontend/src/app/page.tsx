"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3, CalendarRange, Download, GitMerge, Layers, LayoutDashboard, LogOut, Table2 } from "lucide-react";
import { CsvPreviewStep } from "@/components/CsvPreviewStep";
import { EventInsightsDashboard } from "@/components/EventInsightsDashboard";
import { OrgResolverPanel } from "@/components/OrgResolverPanel";
import { OverviewDashboard } from "@/components/OverviewDashboard";
import { SchemaInspector } from "@/components/SchemaInspector";
import { TableExplorer } from "@/components/TableExplorer";
import { UploadPanel } from "@/components/UploadPanel";
import {
  endSession,
  endSessionBeacon,
  getEventInsights,
  getOrgResolver,
  getOverview,
  getPdfReportUrl,
  getSchema,
  postOrgDecision,
  reparseCsv,
  updateSchema,
  uploadFile,
} from "@/lib/api";
import type {
  ColumnClass,
  CsvParseOptions,
  EventInsightsResponse,
  OrgResolverResponse,
  OverviewResponse,
  SchemaResponse,
  UploadSession,
} from "@/lib/types";

type ActiveTab = "overview" | "events" | "orgs" | "explorer" | "schema";

export default function HomePage() {
  const [session, setSession] = useState<UploadSession | null>(null);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [eventInsights, setEventInsights] = useState<EventInsightsResponse | null>(null);
  const [orgResolver, setOrgResolver] = useState<OrgResolverResponse | null>(null);
  const [isSavingOrgs, setIsSavingOrgs] = useState(false);
  const [overviewTable, setOverviewTable] = useState<string>("");
  const [ignoredRelIds, setIgnoredRelIds] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>("overview");
  const [isUploading, setIsUploading] = useState(false);
  const [isReparsingCsv, setIsReparsingCsv] = useState(false);
  const [pendingCsvConfirm, setPendingCsvConfirm] = useState(false);
  const [isSavingSchema, setIsSavingSchema] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    const onUnload = () => {
      endSessionBeacon(session.session_id);
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [session]);

  const refreshAnalytics = useCallback(async (sid: string, tableFilter: string) => {
    const [ov, ev, orgs] = await Promise.all([
      getOverview(sid, tableFilter || undefined),
      getEventInsights(sid),
      getOrgResolver(sid),
    ]);
    setOverview(ov);
    setEventInsights(ev);
    setOrgResolver(orgs);
    if (!ev.is_event_dataset) {
      setActiveTab((prev) => (prev === "events" ? "overview" : prev));
    }
    if (!orgs.has_org_column) {
      setActiveTab((prev) => (prev === "orgs" ? "overview" : prev));
    }
  }, []);

  const loadSessionAnalytics = useCallback(async (sid: string) => {
    const [nextSchema, nextOverview, nextEvents, nextOrgs] = await Promise.all([
      getSchema(sid),
      getOverview(sid),
      getEventInsights(sid),
      getOrgResolver(sid),
    ]);
    setSchema(nextSchema);
    setOverview(nextOverview);
    setEventInsights(nextEvents);
    setOrgResolver(nextOrgs);
    setOverviewTable("");
    setIgnoredRelIds([]);
    setActiveTab("overview");
  }, []);

  const handleUpload = async (file: File) => {
    setError(null);
    setIsUploading(true);
    try {
      if (session) {
        await endSession(session.session_id).catch(() => {});
      }
      const nextSession = await uploadFile(file, true);
      setSession(nextSession);
      if (nextSession.requires_csv_confirmation && nextSession.csv_preview) {
        setPendingCsvConfirm(true);
        setSchema(null);
        setOverview(null);
        setEventInsights(null);
        setOrgResolver(null);
      } else {
        setPendingCsvConfirm(false);
        await loadSessionAnalytics(nextSession.session_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleReparseCsv = async (opts: CsvParseOptions) => {
    if (!session) return;
    setIsReparsingCsv(true);
    setError(null);
    try {
      const updated = await reparseCsv(session.session_id, opts);
      setSession(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-parse CSV.");
    } finally {
      setIsReparsingCsv(false);
    }
  };

  const handleConfirmCsv = async () => {
    if (!session) return;
    setIsReparsingCsv(true);
    try {
      await loadSessionAnalytics(session.session_id);
      setPendingCsvConfirm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to analyze CSV.");
    } finally {
      setIsReparsingCsv(false);
    }
  };

  const handleResetSession = async () => {
    if (session) {
      await endSession(session.session_id).catch(() => {});
    }
    setSession(null);
    setPendingCsvConfirm(false);
    setSchema(null);
    setOverview(null);
    setEventInsights(null);
    setOrgResolver(null);
    setOverviewTable("");
    setIgnoredRelIds([]);
    setError(null);
  };

  const applySchemaUpdate = async (payload: Parameters<typeof updateSchema>[1]) => {
    if (!session) return;
    setIsSavingSchema(true);
    try {
      const updated = await updateSchema(session.session_id, payload);
      setSchema(updated);
      await refreshAnalytics(session.session_id, overviewTable);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update schema.");
    } finally {
      setIsSavingSchema(false);
    }
  };

  const handleOverviewTableChange = async (tbl: string) => {
    setOverviewTable(tbl);
    if (!session) return;
    const ov = await getOverview(session.session_id, tbl || undefined);
    setOverview(ov);
  };

  const handleOrgDecision = async (payload: Parameters<typeof postOrgDecision>[1]) => {
    if (!session) return;
    setIsSavingOrgs(true);
    try {
      const updated = await postOrgDecision(session.session_id, payload);
      setOrgResolver(updated);
      const [ov, ev] = await Promise.all([
        getOverview(session.session_id, overviewTable || undefined),
        getEventInsights(session.session_id),
      ]);
      setOverview(ov);
      setEventInsights(ev);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save organization decision.");
    } finally {
      setIsSavingOrgs(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900">Lumi-Analyze</h1>
              <p className="text-xs text-slate-500">General Database &amp; Tabular Analyzer</p>
            </div>
          </div>

          {session && (
            <div className="flex items-center gap-3">
              <div className="hidden text-right text-xs sm:block">
                <p className="font-medium text-slate-800">{session.filename}</p>
                <p className="text-slate-500">
                  {session.format} · {session.table_count} table(s) ·{" "}
                  {session.total_rows.toLocaleString()} rows
                </p>
              </div>
              {!pendingCsvConfirm && (
                <a
                  href={getPdfReportUrl(session.session_id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export PDF
                </a>
              )}
              <button
                type="button"
                onClick={() => void handleResetSession()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <LogOut className="h-3.5 w-3.5" />
                End Session &amp; Upload New
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {!session ? (
          <div className="py-10">
            <div className="mb-8 text-center">
              <h2 className="text-2xl font-bold tracking-tight text-slate-900">
                Understand any tabular database in seconds
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                Upload any CSV, Excel workbook, or SQLite database. Schema, relationships, and
                insights run locally with optional domain packs.
              </p>
            </div>
            <UploadPanel onFileSelected={handleUpload} isUploading={isUploading} error={error} />
          </div>
        ) : pendingCsvConfirm && session.csv_preview ? (
          <CsvPreviewStep
            filename={session.filename}
            preview={session.csv_preview}
            isReparsing={isReparsingCsv}
            onReparse={handleReparseCsv}
            onConfirm={handleConfirmCsv}
            onCancel={handleResetSession}
          />
        ) : (
          <div className="space-y-6">
            <nav className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
              <button
                type="button"
                onClick={() => setActiveTab("overview")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "overview"
                    ? "bg-indigo-600 text-white"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                <LayoutDashboard className="h-4 w-4" />
                Overview
              </button>

              {eventInsights?.is_event_dataset && (
                <button
                  type="button"
                  onClick={() => setActiveTab("events")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                    activeTab === "events"
                      ? "bg-indigo-600 text-white"
                      : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <CalendarRange className="h-4 w-4" />
                  Insight Pack: Events
                </button>
              )}

              {orgResolver?.has_org_column && (
                <button
                  type="button"
                  onClick={() => setActiveTab("orgs")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                    activeTab === "orgs"
                      ? "bg-indigo-600 text-white"
                      : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <GitMerge className="h-4 w-4" />
                  Org Resolver
                  {orgResolver.summary.unreviewed_count > 0 && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        activeTab === "orgs"
                          ? "bg-white/20 text-white"
                          : "bg-amber-100 text-amber-900"
                      }`}
                    >
                      {orgResolver.summary.unreviewed_count}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setActiveTab("explorer")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "explorer"
                    ? "bg-indigo-600 text-white"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                <Table2 className="h-4 w-4" />
                Table Explorer
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("schema")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "schema"
                    ? "bg-indigo-600 text-white"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                <Layers className="h-4 w-4" />
                Schema &amp; Relationships
              </button>
            </nav>

            {activeTab === "overview" && overview && (
              <OverviewDashboard
                overview={overview}
                tables={session.tables}
                selectedTable={overviewTable}
                onSelectTable={(t) => void handleOverviewTableChange(t)}
              />
            )}

            {activeTab === "events" && eventInsights?.is_event_dataset && (
              <EventInsightsDashboard insights={eventInsights} />
            )}

            {activeTab === "orgs" && orgResolver?.has_org_column && (
              <OrgResolverPanel
                resolver={orgResolver}
                isSaving={isSavingOrgs}
                onDecision={handleOrgDecision}
                onYamlSaved={async () => refreshAnalytics(session.session_id, overviewTable)}
              />
            )}

            {activeTab === "explorer" && schema && (
              <TableExplorer
                sessionId={session.session_id}
                tables={session.tables}
                schema={schema}
              />
            )}

            {activeTab === "schema" && schema && (
              <SchemaInspector
                tables={session.tables}
                schema={schema}
                isSaving={isSavingSchema}
                onColumnTypeChange={async (table, column, type: ColumnClass) =>
                  applySchemaUpdate({ column_updates: [{ table, column, type }] })
                }
                onMaskToggle={async (table, column, mask_by_default) =>
                  applySchemaUpdate({ column_updates: [{ table, column, mask_by_default }] })
                }
                onRollupToggle={async (table, exclude) =>
                  applySchemaUpdate({ rollup_overrides: { [table]: exclude } })
                }
                onAddRelationship={async (add_relationship) =>
                  applySchemaUpdate({ add_relationship })
                }
                onIgnoreRelationship={async (relId) => {
                  const nextIgnored = Array.from(new Set([...ignoredRelIds, relId]));
                  setIgnoredRelIds(nextIgnored);
                  await applySchemaUpdate({ ignored_relationships: nextIgnored });
                }}
                onReset={async () => {
                  setIgnoredRelIds([]);
                  await applySchemaUpdate({ reset_overrides: true });
                }}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}

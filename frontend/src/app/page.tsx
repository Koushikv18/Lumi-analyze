"use client";

import { useState } from "react";
import {
  BarChart3,
  BookOpen,
  Building2,
  Calendar,
  Download,
  MapPin,
  RotateCcw,
  ShieldCheck,
  Table2,
  Trash2,
} from "lucide-react";

import { CityResolverPanel } from "@/components/CityResolverPanel";
import { CsvPreviewStep } from "@/components/CsvPreviewStep";
import { DataHubPanel } from "@/components/DataHubPanel";
import { EventInsightsDashboard } from "@/components/EventInsightsDashboard";
import { OrgResolverPanel } from "@/components/OrgResolverPanel";
import { StoryDashboard } from "@/components/StoryDashboard";
import { AuditPanel } from "@/components/AuditPanel";
import { UploadPanel } from "@/components/UploadPanel";
import {
  addUserRelationship,
  analyzeDemoDataset,
  analyzeUploadedFile,
  clearBrowserSession,
  confirmCsvOptions,
  exportReportPdf,
  ignoreSchemaRelationship,
  overrideSchemaColumn,
  recomputeAnalytics,
  reparseCsvOptions,
  resetSchemaOverrides,
  submitCityReviewDecision,
  submitOrgReviewDecision,
  toggleRollupExclusion,
  toggleSchemaColumnMask,
  updateAliasesYamlText,
  updateCityAliasesYamlText,
  type FullAnalysisBundle,
  type ProgressUpdate,
} from "@/lib/browserSession";
import type {
  CityResolverResponse,
  ColumnClass,
  CsvParseOptions,
  EventInsightsResponse,
  OrgResolverResponse,
  OverviewResponse,
  SchemaResponse,
  StoryResponse,
  UploadSession,
} from "@/lib/types";

type ActiveTab = "story" | "events" | "colleges" | "data";
type PlacesSubTab = "orgs" | "cities";

export default function HomePage() {
  const [session, setSession] = useState<UploadSession | null>(null);
  const [schemaFingerprint, setSchemaFingerprint] = useState<string>("");
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [eventInsights, setEventInsights] = useState<EventInsightsResponse | null>(null);
  const [orgResolver, setOrgResolver] = useState<OrgResolverResponse | null>(null);
  const [cityResolver, setCityResolver] = useState<CityResolverResponse | null>(null);
  const [story, setStory] = useState<StoryResponse | null>(null);

  const [pendingCsvBundle, setPendingCsvBundle] = useState<FullAnalysisBundle | null>(null);
  const [isReparsingCsv, setIsReparsingCsv] = useState(false);

  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState<ProgressUpdate | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isMutating, setIsMutating] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  const [activeTab, setActiveTab] = useState<ActiveTab>("story");
  const [placesSubTab, setPlacesSubTab] = useState<PlacesSubTab>("orgs");
  const [includeRollups, setIncludeRollups] = useState<boolean>(false);

  const applyAnalyticsBundle = (data: Omit<FullAnalysisBundle, "session">) => {
    setSchema(data.schema);
    setOverview(data.overview);
    setEventInsights(data.eventInsights);
    setOrgResolver(data.orgResolver);
    setCityResolver(data.cityResolver);
    setStory(data.story);
  };

  const applyFullBundle = (
    res: FullAnalysisBundle & { schemaFingerprint?: string },
    fp?: string
  ) => {
    const resolvedFp = res.schemaFingerprint ?? fp ?? schemaFingerprint;
    setSchemaFingerprint(resolvedFp);

    if (res.session.requires_csv_confirmation && res.session.csv_preview) {
      setPendingCsvBundle(res);
      return;
    }

    setSession(res.session);
    applyAnalyticsBundle(res);
    setActiveTab("story");
    if (!res.orgResolver.has_org_column && res.cityResolver.has_city_column) {
      setPlacesSubTab("cities");
    } else {
      setPlacesSubTab("orgs");
    }
  };

  const [auditFile, setAuditFile] = useState<File | null>(null);
  const handleUpload = async (file: File) => {
    setAuditFile(/\.(xlsx|xls|csv)$/i.test(file.name) ? file : null);
    setIsUploading(true);
    setUploadError(null);
    setProgress({ stage: "Opening file", pct: 2 });
    try {
      const res = await analyzeUploadedFile(file, (p) => setProgress(p), includeRollups);
      applyFullBundle(res);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not read this file.");
    } finally {
      setIsUploading(false);
      setProgress(null);
    }
  };

  const handleLoadDemo = async () => {
    setIsUploading(true);
    setUploadError(null);
    setProgress({ stage: "Loading demo dataset", pct: 5 });
    try {
      const res = await analyzeDemoDataset((p) => setProgress(p), includeRollups);
      applyFullBundle(res);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not load demo dataset.");
    } finally {
      setIsUploading(false);
      setProgress(null);
    }
  };

  const handleReparseCsv = async (opts: CsvParseOptions) => {
    setIsReparsingCsv(true);
    setUploadError(null);
    try {
      const updated = await reparseCsvOptions(opts, schemaFingerprint, includeRollups);
      setPendingCsvBundle(updated);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to re-read CSV.");
    } finally {
      setIsReparsingCsv(false);
    }
  };

  const handleConfirmCsv = async () => {
    if (!pendingCsvBundle) return;
    setIsReparsingCsv(true);
    try {
      const confirmedSession = await confirmCsvOptions();
      const s = confirmedSession ?? {
        ...pendingCsvBundle.session,
        requires_csv_confirmation: false,
      };
      setSession(s);
      applyAnalyticsBundle(pendingCsvBundle);
      setPendingCsvBundle(null);
      setActiveTab("story");
    } finally {
      setIsReparsingCsv(false);
    }
  };

  const handleResetSession = async () => {
    setAuditFile(null);
    await clearBrowserSession();
    setSession(null);
    setPendingCsvBundle(null);
    setSchema(null);
    setOverview(null);
    setEventInsights(null);
    setOrgResolver(null);
    setCityResolver(null);
    setStory(null);
    setUploadError(null);
    setIncludeRollups(false);
    setActiveTab("story");
  };

  const handleToggleIncludeRollups = async (next: boolean) => {
    setIncludeRollups(next);
    if (!session) return;
    setIsMutating(true);
    try {
      const updated = await recomputeAnalytics(schemaFingerprint, next);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleExportPdf = async () => {
    if (!session) return;
    setIsExportingPdf(true);
    try {
      const blob = await exportReportPdf(schemaFingerprint, includeRollups);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const base = session.filename.replace(/\.[^.]+$/, "");
      a.download = `lumi-analyze-story-${base}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleColumnTypeChange = async (table: string, column: string, type: ColumnClass) => {
    setIsMutating(true);
    try {
      const updated = await overrideSchemaColumn(
        schemaFingerprint,
        table,
        column,
        type,
        includeRollups
      );
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleMaskToggle = async (table: string, column: string, mask: boolean) => {
    setIsMutating(true);
    try {
      const updated = await toggleSchemaColumnMask(
        schemaFingerprint,
        table,
        column,
        mask,
        includeRollups
      );
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleRollupToggle = async (table: string, exclude: boolean) => {
    setIsMutating(true);
    try {
      const updated = await toggleRollupExclusion(
        schemaFingerprint,
        table,
        exclude,
        includeRollups
      );
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleAddRel = async (rel: {
    from_table: string;
    from_column: string;
    to_table: string;
    to_column: string;
    type: "foreign_key" | "shared_entity";
  }) => {
    setIsMutating(true);
    try {
      const updated = await addUserRelationship(schemaFingerprint, rel, includeRollups);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleIgnoreRel = async (relId: string) => {
    setIsMutating(true);
    try {
      const updated = await ignoreSchemaRelationship(schemaFingerprint, relId, includeRollups);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleResetSchema = async () => {
    setIsMutating(true);
    try {
      const updated = await resetSchemaOverrides(schemaFingerprint, includeRollups);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleOrgDecision = async (payload: {
    action: "accept" | "reject" | "rename" | "split" | "undo" | "reset";
    original?: string;
    canonical?: string;
  }) => {
    setIsMutating(true);
    try {
      const updated = await submitOrgReviewDecision(
        schemaFingerprint,
        payload.action,
        payload.original,
        payload.canonical,
        includeRollups
      );
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleOrgYamlSaved = async (yamlText: string) => {
    setIsMutating(true);
    try {
      const updated = await updateAliasesYamlText(schemaFingerprint, yamlText, includeRollups);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleCityDecision = async (payload: {
    action: "accept" | "reject" | "rename" | "split" | "undo" | "reset";
    original?: string;
    canonical?: string;
  }) => {
    setIsMutating(true);
    try {
      const updated = await submitCityReviewDecision(
        schemaFingerprint,
        payload.action,
        payload.original,
        payload.canonical,
        includeRollups
      );
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const handleCityYamlSaved = async (yamlText: string) => {
    setIsMutating(true);
    try {
      const updated = await updateCityAliasesYamlText(schemaFingerprint, yamlText, includeRollups);
      applyAnalyticsBundle(updated);
    } finally {
      setIsMutating(false);
    }
  };

  const orgUnreviewed = orgResolver?.summary.unreviewed_count ?? 0;
  const cityUnreviewed = cityResolver?.summary.unreviewed_count ?? 0;
  const totalPlacesUnreviewed = orgUnreviewed + cityUnreviewed;
  const cityRefreshToken = cityResolver
    ? `${cityResolver.summary.distinct_canonical}_${cityResolver.summary.auto_merged_variants}`
    : "";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-slate-900">Lumi-Analyze</h1>
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
                  <ShieldCheck className="h-3 w-3 text-indigo-600" />
                  Your file never leaves your device
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Understand event registrations and spreadsheets in seconds
              </p>
            </div>
          </div>

          {session && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                {session.filename} · {session.total_rows.toLocaleString()} rows
              </span>

              {overview && (overview.excluded_rollups.length > 0 || includeRollups) && (
                <button
                  type="button"
                  onClick={() => void handleToggleIncludeRollups(!includeRollups)}
                  className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    includeRollups
                      ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {includeRollups ? "Summary sheet included" : "Summary sheet not counted twice"}
                </button>
              )}

              <button
                type="button"
                disabled={isExportingPdf}
                onClick={() => void handleExportPdf()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                {isExportingPdf ? "Exporting PDF..." : "Export PDF"}
              </button>

              <button
                type="button"
                onClick={() => void handleResetSession()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                New File
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {!session && !pendingCsvBundle && (
          <div className="py-8">
            <div className="mx-auto mb-8 max-w-2xl text-center">
              <h2 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                Turn raw registration sheets into clear answers
              </h2>
              <p className="mt-2 text-sm text-slate-600">
                Drop an Excel workbook, CSV, JSON, Parquet, or SQLite file. Personal emails, names, phones, and student IDs are hidden automatically.
              </p>
            </div>
            <UploadPanel
              onFileSelected={handleUpload}
              onLoadDemo={handleLoadDemo}
              isUploading={isUploading}
              progress={progress}
              error={uploadError}
            />
          </div>
        )}

        {pendingCsvBundle && pendingCsvBundle.session.csv_preview && (
          <CsvPreviewStep
            filename={pendingCsvBundle.session.filename}
            preview={pendingCsvBundle.session.csv_preview}
            isReparsing={isReparsingCsv}
            onReparse={handleReparseCsv}
            onConfirm={handleConfirmCsv}
            onCancel={handleResetSession}
          />
        )}

        {session && overview && schema && eventInsights && orgResolver && cityResolver && story && (
          <div>
            {/* Four Navigation Tabs */}
            <nav
              aria-label="Primary sections"
              className="mb-6 flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3"
            >
              <button
                type="button"
                onClick={() => setActiveTab("story")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "story"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                <BookOpen className="h-4 w-4" />
                Story
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("events")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "events"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Calendar className="h-4 w-4" />
                Events
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("colleges")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "colleges"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Building2 className="h-4 w-4" />
                Colleges
                {totalPlacesUnreviewed > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold ${
                      activeTab === "colleges"
                        ? "bg-white/20 text-white"
                        : "bg-indigo-50 text-indigo-700"
                    }`}
                  >
                    {totalPlacesUnreviewed}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("data")}
                className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "data"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                <Table2 className="h-4 w-4" />
                Data
              </button>

              {isMutating && (
                <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-slate-500">
                  <RotateCcw className="h-3.5 w-3.5 animate-spin" />
                  Updating...
                </span>
              )}
            </nav>

            {activeTab === "story" && (
              <StoryDashboard
                story={story}
                unreviewedCollegesCount={orgUnreviewed}
                onOpenColleges={() => {
                  setPlacesSubTab("orgs");
                  setActiveTab("colleges");
                }}
              />
            )}

            {activeTab === "events" && <EventInsightsDashboard insights={eventInsights} />}

            {activeTab === "colleges" && (
              <div className="space-y-4">
                {cityResolver.has_city_column && (
                  <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
                    <button
                      type="button"
                      onClick={() => setPlacesSubTab("orgs")}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        placesSubTab === "orgs"
                          ? "bg-slate-900 text-white"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <Building2 className="h-3.5 w-3.5" />
                      Colleges{orgUnreviewed > 0 ? ` (${orgUnreviewed})` : ""}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPlacesSubTab("cities")}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        placesSubTab === "cities"
                          ? "bg-slate-900 text-white"
                          : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <MapPin className="h-3.5 w-3.5" />
                      Cities{cityUnreviewed > 0 ? ` (${cityUnreviewed})` : ""}
                    </button>
                  </div>
                )}

                {(!cityResolver.has_city_column || placesSubTab === "orgs") && (
                  <OrgResolverPanel
                    resolver={orgResolver}
                    isSaving={isMutating}
                    onDecision={handleOrgDecision}
                    onYamlSaved={handleOrgYamlSaved}
                  />
                )}

                {cityResolver.has_city_column && placesSubTab === "cities" && (
                  <CityResolverPanel
                    resolver={cityResolver}
                    isSaving={isMutating}
                    onDecision={handleCityDecision}
                    onYamlSaved={handleCityYamlSaved}
                  />
                )}
              </div>
            )}

            {activeTab === "data" && auditFile && <AuditPanel file={auditFile} />}
            {activeTab === "data" && (
              <DataHubPanel
                sessionId={session.session_id}
                tables={session.tables}
                schema={schema}
                overview={overview}
                isSavingSchema={isMutating}
                refreshToken={cityRefreshToken}
                onColumnTypeChange={handleColumnTypeChange}
                onMaskToggle={handleMaskToggle}
                onRollupToggle={handleRollupToggle}
                onAddRelationship={handleAddRel}
                onIgnoreRelationship={handleIgnoreRel}
                onResetSchema={handleResetSchema}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}

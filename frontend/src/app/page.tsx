"use client";

import { useEffect, useState } from "react";
import { BarChart3, Layers, LogOut, Table2 } from "lucide-react";
import { SchemaInspector } from "@/components/SchemaInspector";
import { UploadPanel } from "@/components/UploadPanel";
import { endSession, endSessionBeacon, getSchema, updateSchema, uploadFile } from "@/lib/api";
import type { ColumnClass, SchemaResponse, UploadSession } from "@/lib/types";

type ActiveTab = "schema" | "tables";

export default function HomePage() {
  const [session, setSession] = useState<UploadSession | null>(null);
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [ignoredRelIds, setIgnoredRelIds] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>("schema");
  const [isUploading, setIsUploading] = useState(false);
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

  const handleUpload = async (file: File) => {
    setError(null);
    setIsUploading(true);
    try {
      if (session) {
        await endSession(session.session_id).catch(() => {});
      }
      const nextSession = await uploadFile(file);
      const nextSchema = await getSchema(nextSession.session_id);
      setSession(nextSession);
      setSchema(nextSchema);
      setActiveTab("schema");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleResetSession = async () => {
    if (session) {
      await endSession(session.session_id).catch(() => {});
    }
    setSession(null);
    setSchema(null);
    setError(null);
  };

  const applySchemaUpdate = async (
    payload: Parameters<typeof updateSchema>[1]
  ) => {
    if (!session) return;
    setIsSavingSchema(true);
    try {
      const updated = await updateSchema(session.session_id, payload);
      setSchema(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update schema.");
    } finally {
      setIsSavingSchema(false);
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
              <p className="text-xs text-slate-500">Local Tabular &amp; Event Analytics</p>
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
                Upload an event registration workbook or any CSV, Excel, or SQLite database.
                Everything runs locally and uploads are deleted when your session ends.
              </p>
            </div>
            <UploadPanel onFileSelected={handleUpload} isUploading={isUploading} error={error} />
          </div>
        ) : (
          <div className="space-y-6">
            <nav className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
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
              <button
                type="button"
                onClick={() => setActiveTab("tables")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                  activeTab === "tables"
                    ? "bg-indigo-600 text-white"
                    : "bg-white text-slate-700 border border-slate-200 hover:bg-slate-100"
                }`}
              >
                <Table2 className="h-4 w-4" />
                Ingested Tables ({session.table_count})
              </button>
            </nav>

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
                  await applySchemaUpdate({
                    ignored_relationships: nextIgnored,
                  });
                }}
                onReset={async () => {
                  setIgnoredRelIds([]);
                  await applySchemaUpdate({ reset_overrides: true });
                }}
              />
            )}

            {activeTab === "tables" && (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
                <h2 className="text-lg font-semibold text-slate-900">Ingested Tables</h2>
                <p className="text-sm text-slate-500">
                  Loaded {session.table_count} table(s) totaling{" "}
                  {session.total_rows.toLocaleString()} non-empty rows into local DuckDB.
                </p>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {session.tables.map((t) => (
                    <div
                      key={t.name}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Table2 className="h-4 w-4 text-indigo-600 shrink-0" />
                          <h3 className="font-medium text-slate-900 truncate" title={t.name}>
                            {t.name}
                          </h3>
                        </div>
                        <span className="rounded-md bg-white px-2 py-0.5 text-xs font-medium text-slate-600 border border-slate-200">
                          {t.row_count.toLocaleString()} rows
                        </span>
                      </div>
                      <p className="mt-2 text-xs text-slate-500">
                        {t.column_count} columns
                        {t.header_row_index ? ` · header row ${t.header_row_index}` : " · inferred headers"}
                        {t.blank_rows_removed > 0 ? ` · ${t.blank_rows_removed} blank rows cleaned` : ""}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

"use client";

import { useState } from "react";
import { BarChart2, GitBranch, Table2 } from "lucide-react";

import type { ColumnClass, OverviewResponse, SchemaResponse, TableSummary } from "@/lib/types";
import { ColumnStatsPanel } from "./ColumnStatsPanel";
import { SchemaInspector } from "./SchemaInspector";
import { TableExplorer } from "./TableExplorer";

type DataSubTab = "explorer" | "stats" | "schema";

interface DataHubPanelProps {
  sessionId: string;
  tables: TableSummary[];
  schema: SchemaResponse;
  overview: OverviewResponse;
  isSavingSchema: boolean;
  refreshToken?: string;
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
  onResetSchema: () => Promise<void>;
}

export function DataHubPanel({
  sessionId,
  tables,
  schema,
  overview,
  isSavingSchema,
  refreshToken,
  onColumnTypeChange,
  onMaskToggle,
  onRollupToggle,
  onAddRelationship,
  onIgnoreRelationship,
  onResetSchema,
}: DataHubPanelProps) {
  const [subTab, setSubTab] = useState<DataSubTab>("explorer");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setSubTab("explorer")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            subTab === "explorer"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          <Table2 className="h-3.5 w-3.5" />
          Row Explorer
        </button>

        <button
          type="button"
          onClick={() => setSubTab("stats")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            subTab === "stats"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          <BarChart2 className="h-3.5 w-3.5" />
          Column Statistics
        </button>

        <button
          type="button"
          onClick={() => setSubTab("schema")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            subTab === "schema"
              ? "bg-slate-900 text-white"
              : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
          }`}
        >
          <GitBranch className="h-3.5 w-3.5" />
          Schema ({Object.keys(schema.tables).length})
        </button>
      </div>

      {subTab === "explorer" && (
        <TableExplorer
          sessionId={sessionId}
          tables={tables}
          schema={schema}
          refreshToken={refreshToken}
        />
      )}

      {subTab === "stats" && <ColumnStatsPanel overview={overview} />}

      {subTab === "schema" && (
        <SchemaInspector
          tables={tables}
          schema={schema}
          isSaving={isSavingSchema}
          onColumnTypeChange={onColumnTypeChange}
          onMaskToggle={onMaskToggle}
          onRollupToggle={onRollupToggle}
          onAddRelationship={onAddRelationship}
          onIgnoreRelationship={onIgnoreRelationship}
          onReset={onResetSchema}
        />
      )}
    </div>
  );
}

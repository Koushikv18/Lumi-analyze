"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  AlertCircle,
  Database,
  FileJson,
  FileSpreadsheet,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";

import { getDeviceSafeFileLimitBytes } from "@/lib/engine/security";
import type { ProgressUpdate } from "@/lib/browserSession";

interface UploadPanelProps {
  onFileSelected: (file: File) => Promise<void>;
  onLoadDemo: () => Promise<void>;
  isUploading: boolean;
  progress: ProgressUpdate | null;
  error: string | null;
}

export function UploadPanel({
  onFileSelected,
  onLoadDemo,
  isUploading,
  progress,
  error,
}: UploadPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [limitMb, setLimitMb] = useState(250);

  useEffect(() => {
    setLimitMb(Math.round(getDeviceSafeFileLimitBytes() / (1024 * 1024)));
  }, []);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    void onFileSelected(files[0]);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    handleFiles(e.dataTransfer.files);
  };

  return (
    <div className="mx-auto max-w-3xl">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => !isUploading && inputRef.current?.click()}
        className={`cursor-pointer rounded-2xl border-2 border-dashed p-10 text-center transition ${
          dragging
            ? "border-indigo-600 bg-indigo-50/70"
            : "border-slate-300 bg-white hover:border-indigo-400 hover:bg-slate-50/70"
        } ${isUploading ? "pointer-events-none opacity-85" : ""}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.xlsx,.json,.parquet,.sqlite,.db,.sqlite3"
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = "";
          }}
        />

        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
          <Upload className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-semibold text-slate-900">
          {isUploading
            ? progress?.stage || "Loading dataset locally in your browser..."
            : "Upload CSV, Excel (.xlsx), JSON, Parquet, or SQLite"}
        </h2>
        <p className="mt-1.5 text-sm text-slate-500">
          Drag and drop your file here, or click to browse (up to {limitMb} MB in-memory)
        </p>

        {isUploading && progress && (
          <div className="mx-auto mt-5 max-w-md">
            <div className="mb-1 flex items-center justify-between text-xs font-medium text-indigo-700">
              <span>{progress.stage}</span>
              <span>{progress.pct}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className="h-full rounded-full bg-indigo-600 transition-all duration-200"
                style={{ width: `${Math.max(4, Math.min(100, progress.pct))}%` }}
              />
            </div>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
            CSV &amp; multi-sheet XLSX
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <FileJson className="h-3.5 w-3.5 text-amber-600" />
            JSON / JSONL &amp; Parquet
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <Database className="h-3.5 w-3.5 text-indigo-600" />
            SQLite via sql.js (.db, .sqlite)
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <ShieldCheck className="h-3.5 w-3.5 text-sky-600" />
            100% browser-only · DuckDB-WASM · Zero uploads
          </span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm">
        <div className="text-slate-600">
          <span className="font-medium text-slate-800">Want to explore right away?</span> Try our synthetic campus event workbook (no real data).
        </div>
        <button
          type="button"
          disabled={isUploading}
          onClick={() => void onLoadDemo()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Load Demo Dataset
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <div>
            <p className="font-medium">Could not load file</p>
            <p className="mt-0.5 text-rose-700">{error}</p>
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import { useRef, useState, type DragEvent } from "react";
import { AlertCircle, Database, FileSpreadsheet, ShieldCheck, Upload } from "lucide-react";

interface UploadPanelProps {
  onFileSelected: (file: File) => Promise<void>;
  isUploading: boolean;
  error: string | null;
}

export function UploadPanel({ onFileSelected, isUploading, error }: UploadPanelProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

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
        } ${isUploading ? "pointer-events-none opacity-60" : ""}`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.xlsx,.sqlite,.db,.sqlite3"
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
          {isUploading ? "Inspecting & loading database locally..." : "Upload CSV, Excel (.xlsx), or SQLite"}
        </h2>
        <p className="mt-1.5 text-sm text-slate-500">
          Drag and drop your file here, or click to browse (max 50 MB)
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />
            CSV &amp; multi-sheet XLSX
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <Database className="h-3.5 w-3.5 text-indigo-600" />
            SQLite read-only (.db, .sqlite)
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1">
            <ShieldCheck className="h-3.5 w-3.5 text-sky-600" />
            100% local · PII masked · Auto-deleted
          </span>
        </div>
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

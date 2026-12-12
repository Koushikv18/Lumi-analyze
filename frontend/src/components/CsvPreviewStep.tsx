"use client";

import { useState } from "react";
import { Check, FileSpreadsheet, RefreshCw } from "lucide-react";
import type { CsvParseOptions, CsvPreviewData } from "@/lib/types";

interface CsvPreviewStepProps {
  filename: string;
  preview: CsvPreviewData;
  isReparsing: boolean;
  onReparse: (opts: CsvParseOptions) => Promise<void>;
  onConfirm: () => Promise<void>;
  onCancel: () => Promise<void>;
}

export function CsvPreviewStep({
  filename,
  preview,
  isReparsing,
  onReparse,
  onConfirm,
  onCancel,
}: CsvPreviewStepProps) {
  const [opts, setOpts] = useState<CsvParseOptions>(preview.options);

  const applyOpts = async (next: CsvParseOptions) => {
    setOpts(next);
    await onReparse(next);
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                CSV Import Preview: {filename}
              </h2>
              <p className="text-xs text-slate-500">
                Detected {preview.total_rows.toLocaleString()} rows &amp; {preview.columns.length}{" "}
                columns. Verify delimiter, encoding, decimal format, and date order before analyzing.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onCancel()}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isReparsing}
              onClick={() => void onConfirm()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Check className="h-4 w-4" />
              Confirm &amp; Analyze
            </button>
          </div>
        </div>

        {/* Dialect controls */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
          <label className="space-y-1">
            <span className="font-medium text-slate-600">Delimiter</span>
            <select
              aria-label="CSV Delimiter"
              value={opts.delimiter}
              disabled={isReparsing}
              onChange={(e) => void applyOpts({ ...opts, delimiter: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
            >
              <option value=",">Comma (,)</option>
              <option value=";">Semicolon (;)</option>
              <option value={"\t"}>Tab (\t)</option>
              <option value="|">Pipe (|)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-600">Encoding</span>
            <select
              aria-label="CSV Encoding"
              value={opts.encoding}
              disabled={isReparsing}
              onChange={(e) => void applyOpts({ ...opts, encoding: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
            >
              <option value="utf-8">UTF-8</option>
              <option value="utf-8-sig">UTF-8 BOM</option>
              <option value="cp1252">Windows-1252</option>
              <option value="latin-1">Latin-1</option>
              <option value="utf-16">UTF-16</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-600">Decimal Separator</span>
            <select
              aria-label="Decimal Separator"
              value={opts.decimal}
              disabled={isReparsing}
              onChange={(e) => {
                const dec = e.target.value as "." | ",";
                void applyOpts({
                  ...opts,
                  decimal: dec,
                  thousands: dec === "," ? "." : null,
                });
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
            >
              <option value=".">Dot (1,234.56)</option>
              <option value=",">Comma (1.234,56)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-medium text-slate-600">Date Order</span>
            <select
              aria-label="Date Order"
              value={opts.dayfirst ? "dmy" : "mdy"}
              disabled={isReparsing}
              onChange={(e) => void applyOpts({ ...opts, dayfirst: e.target.value === "dmy" })}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
            >
              <option value="mdy">Year/Month first (YYYY-MM-DD / MM/DD)</option>
              <option value="dmy">Day-first (DD/MM/YYYY / DD.MM.YYYY)</option>
            </select>
          </label>

          <label className="flex items-end gap-2 pb-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={opts.has_header}
              disabled={isReparsing}
              onChange={(e) => void applyOpts({ ...opts, has_header: e.target.checked })}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span className="font-medium text-slate-700">First row is header</span>
          </label>
        </div>

        {/* Preview Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr>
                {preview.columns.map((c) => (
                  <th key={c} className="whitespace-nowrap px-3 py-2 font-semibold text-slate-700">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isReparsing ? (
                <tr>
                  <td colSpan={Math.max(1, preview.columns.length)} className="px-4 py-6 text-center text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Re-parsing preview...
                    </span>
                  </td>
                </tr>
              ) : (
                preview.preview_rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/70">
                    {preview.columns.map((col) => (
                      <td key={col} className="max-w-xs truncate whitespace-nowrap px-3 py-2 text-slate-700">
                        {row[col] === null || row[col] === undefined ? (
                          <span className="text-slate-300">—</span>
                        ) : (
                          String(row[col])
                        )}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

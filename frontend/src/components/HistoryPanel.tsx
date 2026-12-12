"use client";
import { useState } from "react";
import * as XLSX from "xlsx";
import { compare, forecast } from "@/lib/engine/history";

export function HistoryPanel() {
  const [rows, setRows] = useState<ReturnType<typeof compare>>([]);
  const [error, setError] = useState("");
  const load = async (files: File[]) => {
    try {
      setError("");
      const events = await Promise.all(files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map(async (f) => {
        const wb = XLSX.read(await f.arrayBuffer(), { type: "array" });
        return { name: f.name, sheets: wb.SheetNames.map((name) => ({ name, rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "" }) })) };
      }));
      setRows(compare(events));
    } catch (e) { setError(String(e)); }
  };
  const next = forecast(rows.map((r) => r.registrations));
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Compare past events</h2>
      <p className="text-sm">Select one file per event, named in date order (for example 2024.xlsx, 2025.xlsx).</p>
      <input type="file" multiple accept=".xlsx,.xls,.csv" onChange={(e) => load(Array.from(e.target.files ?? []))} />
      {error && <p role="alert">{error}</p>}
      <ul className="text-sm">
        {rows.map((r) => <li key={r.name}>{r.name}: {r.registrations} registrations, {r.returningColleges} returning colleges, {r.returningPeople} returning people</li>)}
      </ul>
      {rows.length > 0 && <p>{next === null ? "No forecast: needs 4 or more events and a trend that beats the average." : `Rough next-event estimate: ${next} registrations.`}</p>}
    </section>
  );
}

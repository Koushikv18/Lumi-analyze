"use client";
import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { insights } from "@/lib/engine/insights";
import { auditWorkbook } from "@/lib/engine/audit";

export function AuditPanel({ file }: { file: File }) {
  const [result, setResult] = useState<ReturnType<typeof auditWorkbook> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setResult(null);
    setError("");
    file.arrayBuffer().then((buf) => {
      const wb = XLSX.read(buf, { type: "array" });
      const sheets = wb.SheetNames.map((name) => ({
        name,
        rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "", blankrows: true }),
      }));
      if (live) setResult(auditWorkbook(sheets));
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [file]);

  if (error) return <p role="alert">Audit failed: {error}</p>;
  if (!result) return <p>Auditing sheets…</p>;
  const t = result.totals;
  const x = insights(result.entries);
  return (
    <section className="mb-6 space-y-4">
      <h2 className="text-lg font-semibold">Sheet audit</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Registrations", t.registrations], ["Teams", t.teams], ["People", t.people], ["Unique people", t.uniquePeople]].map(([label, n]) => (
          <div key={label} className="rounded-lg border p-3">
            <div className="text-3xl font-bold">{n}</div>
            <div className="text-sm opacity-70">{label}</div>
          </div>
        ))}
      </div>
      {result.sheets.map((s) => (
        <details key={s.sheet} className="rounded-lg border p-3">
          <summary>{s.sheet}: {s.rowsRead} rows, {s.people} people, {s.skipped.length} skipped</summary>
          <p className="mt-2 text-sm">Header row: {s.headerRow ?? "not found"}. Name columns: {s.personColumns.join(", ") || "none"}</p>
          <ul className="mt-2 max-h-48 overflow-auto text-sm">
            {s.skipped.map((k) => <li key={k.row}>Row {k.row}: {k.reason}</li>)}
          </ul>
        </details>
      ))}
      <h2 className="text-lg font-semibold">Events</h2>
      <Table head={["Event", "People", "Teams", "Avg size", "Share"]} rows={x.events.map((e) => [e.event, e.people, e.teams, e.size, `${e.share}%`])} />
      <h2 className="text-lg font-semibold">Colleges</h2>
      <Table head={["College", "People", "Events"]} rows={x.colleges.slice(0, 10).map((c) => [c.college, c.people, c.events])} />
      <p>{x.repeat} people joined more than one event.</p>
      <h2 className="text-lg font-semibold">Action plan (ideas to test, not proven causes)</h2>
      <ol className="list-decimal space-y-2 pl-5">
        {x.actions.map((a) => (
          <li key={a.finding}><b>{a.finding}</b> {a.action} Measure: {a.measure} Confidence: {a.confidence}.</li>
        ))}
      </ol>
    </section>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr>{head.map((h) => <th key={h} className="border-b p-2">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={String(r[0])}>{r.map((c, i) => <td key={i} className="border-b p-2">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

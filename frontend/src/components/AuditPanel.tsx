"use client";
import { useEffect, useState } from "react";
import * as XLSX from "xlsx";
import { cleanSheets, type Renames } from "@/lib/engine/clean";
import { breakdowns } from "@/lib/engine/history";
import { HistoryPanel } from "./HistoryPanel";
import { insights } from "@/lib/engine/insights";
import { auditWorkbook, type Sheet } from "@/lib/engine/audit";

export function AuditPanel({ file }: { file: File }) {
  const [raw, setRaw] = useState<Sheet[] | null>(null);
  const [history, setHistory] = useState<Renames[]>(() => {
    try { return [JSON.parse(localStorage.getItem("lumi-college-renames") || "{}")]; } catch { return [{}]; }
  });
  const renames = history[history.length - 1];
  const save = (next: Renames[]) => {
    setHistory(next);
    try { localStorage.setItem("lumi-college-renames", JSON.stringify(next[next.length - 1])); } catch {}
  };
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setRaw(null);
    setError("");
    file.arrayBuffer().then((buf) => {
      const wb = XLSX.read(buf, { type: "array" });
      const sheets = wb.SheetNames.map((name) => ({
        name,
        rows: XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: "", blankrows: true }),
      }));
      if (live) setRaw(sheets);
    }).catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [file]);

  if (error) return <p role="alert">Audit failed: {error}</p>;
  if (!raw) return <p>Auditing sheets…</p>;
  const clean = cleanSheets(raw, auditWorkbook(raw).sheets.map((q) => q.headerRow), renames);
  const result = auditWorkbook(clean.sheets);
  const t = result.totals;
  const q = clean.quality;
  const rename = (from: string, to: string) => {
    const target = to.trim().toUpperCase();
    if (!target || target === from) return;
    const moved = Object.fromEntries(Object.entries(renames).map(([k, v]) => [k, v === from ? target : v]));
    save([...history, { ...moved, [from]: target }]);
  };
  const download = () => {
    const wb = XLSX.utils.book_new();
    clean.sheets.forEach((s) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.rows), s.name.slice(0, 31)));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(clean.log), "Lumi change log");
    XLSX.writeFile(wb, "cleaned.xlsx");
  };
  const x = insights(result.entries);
  return (
    <section className="mb-6 space-y-4">
      <h2 className="text-lg font-semibold">Sheet audit</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Entries (team or solo)", t.registrations], ["Teams", t.teams], ["People", t.people], ["Unique people", t.uniquePeople]].map(([label, n]) => (
          <div key={label} className="rounded-lg border p-3">
            <div className="text-3xl font-bold">{n}</div>
            <div className="text-sm opacity-70">{label}</div>
          </div>
        ))}
      </div>
      {result.sheets.map((s) => (
        <details key={s.sheet} className="rounded-lg border p-3">
          <summary>{s.sheet}: {s.rowsRead} rows, {s.people} people, {s.skipped.length} skipped{s.declaredTotal === null ? "" : `, sheet banner says total=${s.declaredTotal}`}</summary>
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
      <h3 className="font-semibold">Merge or rename colleges</h3>
      <p className="text-sm">Type the same name for two colleges to merge them, then press Enter.</p>
      <div className="flex flex-wrap gap-2">
        {x.colleges.map((c) => (
          <input key={c.college} aria-label={`Rename ${c.college}`} defaultValue={c.college} className="rounded border p-2 text-sm"
            onKeyDown={(e) => e.key === "Enter" && rename(c.college, e.currentTarget.value)} />
        ))}
      </div>
      <button className="mr-2 rounded border px-3 py-2" disabled={history.length < 2} onClick={() => save(history.slice(0, -1))}>Undo</button>
      <button className="rounded border px-3 py-2" onClick={download}>Download cleaned .xlsx</button>
      <h3 className="font-semibold">College × event (people)</h3>
      <Table head={["College", ...x.events.map((e) => e.event)]} rows={x.colleges.slice(0, 10).map((c) => [c.college,
        ...x.events.map((e) => result.entries.filter((r) => r.event === e.event).reduce((n, r) => n + r.colleges.filter((k) => k === c.college).length, 0))])} />
      <p>Data quality: {q.invalidEmails} invalid emails, {q.invalidPhones} invalid phones, {q.missingCollege} missing colleges, {q.duplicateRows} duplicate rows.</p>
      {Object.entries(breakdowns(clean.sheets, result.sheets.map((z) => z.headerRow))).map(([title, counts]) => (
        <div key={title}>
          <h3 className="font-semibold">{title}</h3>
          <Table head={["Value", "Rows"]} rows={Object.entries(counts).slice(0, 31)} />
        </div>
      ))}
      <HistoryPanel />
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

/**
 * Browser-only PDF report generator using jsPDF with strict PII scrubbing.
 */

import { jsPDF } from "jspdf";

import type { ColumnSchema, EventInsightsResponse, OverviewResponse, SchemaResponse } from "../types";
import { applyColumnMask, maskEmail, maskPhone, maskStudentId } from "./security";

const EMAIL_ANY_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_ANY_RE =
  /(?<!\d)(?:\+\d{1,3}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3,5}[\s-]?\d{3,5}|\(\d{3,5}\)[\s-]?\d{3,5}[\s-]?\d{3,5})(?!\d)/g;
const USN_ANY_RE = /\b[0-9][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{2,4}\b/g;

export function scrubPiiAndUnicode(text: unknown): string {
  let s = text !== null && text !== undefined ? String(text) : "";
  s = s.replace(EMAIL_ANY_RE, (m) => maskEmail(m));
  s = s.replace(PHONE_ANY_RE, (m) => maskPhone(m));
  s = s.replace(USN_ANY_RE, (m) => maskStudentId(m));
  const replacements: Record<string, string> = {
    "\u2014": "-",
    "\u2013": "-",
    "\u2018": "'",
    "\u2019": "'",
    "\u201c": '"',
    "\u201d": '"',
    "\u2022": "*",
    "\u20b9": "INR ",
    "\u20ac": "EUR ",
    "\u2192": "->",
    "\u2194": "<->",
    "\u00a0": " ",
  };
  for (const [src, dst] of Object.entries(replacements)) {
    s = s.split(src).join(dst);
  }
  return s.replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");
}

export function generatePdfReportBytes(
  filename: string,
  fileFormat: string,
  schema: SchemaResponse,
  overview: OverviewResponse,
  eventInsights: EventInsightsResponse
): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageWidth = 210;
  const margin = 12;
  const maxContentWidth = pageWidth - margin * 2;
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > 280) {
      doc.addPage();
      y = 18;
    }
  };

  const drawHeaderFooter = (pageNum: number, totalPages: number) => {
    doc.setPage(pageNum);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(79, 70, 229);
    doc.text("Lumi-Analyze Report (PII Masked)", margin, 9);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, 11, pageWidth - margin, 11);

    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Page ${pageNum}/${totalPages} - Generated 100% locally in browser`,
      pageWidth / 2,
      290,
      { align: "center" }
    );
  };

  const sectionTitle = (title: string) => {
    ensureSpace(14);
    y += 3;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(scrubPiiAndUnicode(title), margin, y);
    y += 2;
    doc.setDrawColor(203, 213, 225);
    doc.line(margin, y, pageWidth - margin, y);
    y += 5;
  };

  const kvLine = (label: string, value: unknown) => {
    const valStr = scrubPiiAndUnicode(value);
    const wrapped = doc.splitTextToSize(valStr, maxContentWidth - 52);
    ensureSpace(wrapped.length * 5 + 3);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text(scrubPiiAndUnicode(label), margin, y);

    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    doc.text(wrapped, margin + 52, y);
    y += wrapped.length * 4.8 + 1.8;
  };

  // Title block
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(scrubPiiAndUnicode(`Analysis Report: ${filename}`), margin, y);
  y += 6;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  const generatedAt = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  doc.text(
    `Format: ${fileFormat} | Generated: ${generatedAt} | Names, Emails, Phones & Student IDs Masked`,
    margin,
    y
  );
  y += 6;

  // 1. Dataset Overview
  const kpis = overview.kpis;
  sectionTitle("1. Dataset Overview");
  kvLine("Active Tables:", `${kpis.active_table_count} of ${kpis.total_table_count}`);
  kvLine("Total Rows (Active):", kpis.total_rows.toLocaleString());
  kvLine("Missing Cells:", `${kpis.missing_cells.toLocaleString()} (${kpis.missing_pct}%)`);
  kvLine("Exact Duplicate Rows:", kpis.duplicate_rows.toLocaleString());
  if (overview.excluded_rollups.length > 0) {
    kvLine("Excluded Rollups:", overview.excluded_rollups.join(", "));
  }

  // Table summaries (up to 30)
  ensureSpace(12);
  y += 2;
  const colX = [margin, margin + 74, margin + 96, margin + 114, margin + 138, margin + 162];
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y - 4, maxContentWidth, 6, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  doc.text("Table", colX[0] + 1, y);
  doc.text("Rows", colX[1], y);
  doc.text("Cols", colX[2], y);
  doc.text("Missing %", colX[3], y);
  doc.text("Dups", colX[4], y);
  doc.text("Status", colX[5], y);
  y += 5.5;

  doc.setFont("helvetica", "normal");
  for (const t of overview.table_summaries.slice(0, 30)) {
    ensureSpace(6);
    doc.text(scrubPiiAndUnicode(t.table).slice(0, 40), colX[0] + 1, y);
    doc.text(t.row_count.toLocaleString(), colX[1], y);
    doc.text(String(t.column_count), colX[2], y);
    doc.text(`${t.missing_pct}%`, colX[3], y);
    doc.text(String(t.duplicate_rows), colX[4], y);
    doc.text(t.excluded_rollup ? "Rollup" : "Active", colX[5], y);
    y += 5;
  }

  // 2. Schema & Relationships
  sectionTitle("2. Detected Schema & Relationships");
  const typeCounts: Record<string, number> = {};
  const maskedColMap = new Map<string, ColumnSchema>();
  for (const cols of Object.values(schema.tables)) {
    for (const c of cols) {
      typeCounts[c.type] = (typeCounts[c.type] ?? 0) + 1;
      if (c.mask_by_default || c.type === "personal_data") {
        maskedColMap.set(c.column.toLowerCase(), c);
      }
    }
  }
  kvLine(
    "Column Types:",
    Object.entries(typeCounts)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ")
  );
  kvLine("Relationships Found:", String(schema.relationships.length));
  for (const rel of schema.relationships.slice(0, 8)) {
    const line = scrubPiiAndUnicode(`- [${rel.type}] ${rel.description}`);
    const lines = doc.splitTextToSize(line, maxContentWidth);
    ensureSpace(lines.length * 4.5 + 1);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.text(lines, margin, y);
    y += lines.length * 4.3 + 1;
  }

  // 3. Numeric Distributions
  if (overview.numeric_distributions.length > 0) {
    sectionTitle("3. Numeric Distributions");
    for (const d of overview.numeric_distributions.slice(0, 6)) {
      kvLine(
        `${d.table}.${d.column}:`,
        `n=${d.count.toLocaleString()}, min=${d.min}, median=${d.median}, mean=${d.mean}, max=${d.max}`
      );
    }
  }

  // 4. Top Categories
  if (overview.top_categories.length > 0) {
    sectionTitle("4. Top Categories");
    for (const cat of overview.top_categories.slice(0, 5)) {
      const colMeta = maskedColMap.get(cat.column.toLowerCase());
      const topStr = cat.values
        .slice(0, 5)
        .map((v) => `${applyColumnMask(v.label, colMeta, cat.column)} (${v.count})`)
        .join(", ");
      const unrev = cat.unreviewed_count ?? 0;
      const suffix = unrev > 0 ? ` (${unrev} unreviewed)` : "";
      kvLine(`${cat.column}${suffix}:`, topStr);
    }
  }

  // 5. Event Insights
  if (eventInsights.is_event_dataset) {
    sectionTitle("5. Event Insights (Adaptive)");
    const rpe = eventInsights.registrations_per_event;
    if (rpe) {
      const distStr = rpe.total_distinct_ids
        ? ` (${rpe.total_distinct_ids.toLocaleString()} distinct IDs)`
        : "";
      kvLine(
        "Registrations:",
        `${rpe.total_registrations.toLocaleString()} across ${rpe.total_events} events${distStr}`
      );
      kvLine(
        "Top Events:",
        rpe.events
          .slice(0, 8)
          .map((e) => `${e.event} (${e.registrations})`)
          .join(", ")
      );
    }

    const rot = eventInsights.registrations_over_time;
    const peak = eventInsights.peak_periods;
    if (rot && peak) {
      kvLine(
        "Timeline:",
        `${rot.min_date} to ${rot.max_date} (${rot.granularity}); busiest weekday: ${peak.busiest_weekday}`
      );
    }

    const rep = eventInsights.repeat_attendees;
    if (rep) {
      kvLine(
        "Repeat Attendees:",
        `${rep.repeat_attendees.toLocaleString()} of ${rep.unique_attendees.toLocaleString()} unique (${rep.repeat_rate_pct}%) matched by ${rep.matched_by}`
      );
      if (rep.top_repeat_attendees.length > 0) {
        kvLine(
          "Top Repeat (Masked):",
          rep.top_repeat_attendees
            .slice(0, 5)
            .map((r) => `${r.masked_id} (${r.event_count} events)`)
            .join(", ")
        );
      }
    }

    const cs = eventInsights.college_split;
    if (cs) {
      let topC = cs.top_colleges
        .slice(0, 6)
        .map((c) => `${c.college} (${c.count})`)
        .join(", ");
      if ((cs.unreviewed_count ?? 0) > 0) {
        topC += ` [${cs.unreviewed_count} unreviewed variants]`;
      }
      kvLine("Top Colleges:", topC);
    }

    const ds = eventInsights.department_split;
    if (ds) {
      kvLine(
        "Departments:",
        ds.departments
          .slice(0, 6)
          .map((d) => `${d.department} (${d.count})`)
          .join(", ")
      );
    }

    const att = eventInsights.attendance_conversion;
    if (att) {
      kvLine(
        "Attendance Rate:",
        `${att.attendance_rate_pct}% (${att.attended.toLocaleString()} attended / ${(
          att.attended + att.absent
        ).toLocaleString()} marked)`
      );
    }

    const pay = eventInsights.payment_conversion;
    if (pay) {
      const rev =
        pay.total_revenue !== null ? `, revenue=${pay.total_revenue.toLocaleString()}` : "";
      kvLine(
        "Payment Conversion:",
        `${pay.conversion_rate_pct}% (${pay.paid.toLocaleString()} paid / ${pay.total_records.toLocaleString()}${rev})`
      );
    }
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    drawHeaderFooter(p, totalPages);
  }

  const ab = doc.output("arraybuffer");
  return new Uint8Array(ab);
}

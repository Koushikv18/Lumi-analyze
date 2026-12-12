/**
 * Browser-only PDF report generator using jsPDF, aligned directly with the Story page
 * while maintaining strict PII scrubbing across all output text.
 */

import { jsPDF } from "jspdf";

import type {
  ColumnSchema,
  EventInsightsResponse,
  OverviewResponse,
  SchemaResponse,
  StoryResponse,
} from "../types";
import { buildStorySummary } from "./analyticsStory";
import { maskEmail, maskPhone, maskStudentId } from "./security";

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
  eventInsights: EventInsightsResponse,
  storyInput?: StoryResponse
): Uint8Array {
  const story =
    storyInput ??
    buildStorySummary({}, [], schema, overview, eventInsights, overview.excluded_rollups.length === 0);

  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const pageWidth = 210;
  const margin = 14;
  const maxContentWidth = pageWidth - margin * 2;
  let y = 18;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > 278) {
      doc.addPage();
      y = 18;
    }
  };

  const drawHeaderFooter = (pageNum: number, totalPages: number) => {
    doc.setPage(pageNum);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(79, 70, 229);
    doc.text("Lumi-Analyze Story Report", margin, 10);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, 12, pageWidth - margin, 12);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Page ${pageNum} of ${totalPages} - Names, emails, phones, and student IDs are masked`,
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
    const wrapped = doc.splitTextToSize(valStr, maxContentWidth - 48);
    ensureSpace(wrapped.length * 5 + 3);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(51, 65, 85);
    doc.text(scrubPiiAndUnicode(label), margin, y);

    doc.setFont("helvetica", "normal");
    doc.setTextColor(15, 23, 42);
    doc.text(wrapped, margin + 48, y);
    y += wrapped.length * 4.8 + 1.8;
  };

  // Title block
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text(scrubPiiAndUnicode(`Event Summary: ${filename}`), margin, y);
  y += 6;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  const generatedAt = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  doc.text(scrubPiiAndUnicode(`${fileFormat} | Generated ${generatedAt}`), margin, y);
  y += 6;

  // 1. Story Totals (matches Story tab)
  const totals = story.totals;
  sectionTitle("1. At a Glance");
  if (totals.people !== null) kvLine("People:", totals.people.toLocaleString());
  if (totals.teams !== null && !totals.teams_equal_people) {
    kvLine("Teams:", totals.teams.toLocaleString());
  }
  if (totals.events !== null) kvLine("Events:", totals.events.toLocaleString());
  if (totals.colleges !== null) kvLine("Colleges:", totals.colleges.toLocaleString());
  kvLine("Total Registrations:", totals.registrations.toLocaleString());
  if (totals.excluded_summary_sheets.length > 0) {
    kvLine("Not counted twice:", totals.excluded_summary_sheets.join(", "));
  }

  // 2. Key Findings (exact Story findings in order)
  if (story.findings.length > 0) {
    sectionTitle("2. Key Findings");
    for (let idx = 0; idx < story.findings.length; idx++) {
      const f = story.findings[idx];
      const heading = `${idx + 1}. ${f.title}`;
      const sentenceLines = doc.splitTextToSize(scrubPiiAndUnicode(f.sentence), maxContentWidth);
      ensureSpace(10 + sentenceLines.length * 4.8);

      doc.setFont("helvetica", "bold");
      doc.setFontSize(10);
      doc.setTextColor(79, 70, 229);
      doc.text(scrubPiiAndUnicode(heading), margin, y);
      y += 5;

      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(sentenceLines, margin, y);
      y += sentenceLines.length * 4.6 + 2;

      // Top rows backing the chart (count + pct)
      const topItems = f.data.slice(0, 6);
      for (const item of topItems) {
        const pctStr = item.pct !== undefined ? ` (${item.pct}%)` : "";
        const teamStr =
          item.secondary_value !== undefined && f.secondary_label
            ? ` | ${f.secondary_label}: ${item.secondary_value.toLocaleString()}`
            : "";
        const line = scrubPiiAndUnicode(
          `  - ${item.label}: ${item.value.toLocaleString()}${pctStr}${teamStr}`
        );
        const wrapped = doc.splitTextToSize(line, maxContentWidth - 4);
        ensureSpace(wrapped.length * 4.4);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.5);
        doc.setTextColor(51, 65, 85);
        doc.text(wrapped, margin + 2, y);
        y += wrapped.length * 4.2 + 0.8;
      }
      y += 2;
    }
  }

  // 3. Clean Places Summary (when cities exist and weren't already covered in top 5 findings)
  const citySplit = eventInsights.city_split;
  const cityCategories = overview.top_categories.filter((c) =>
    c.values.length > 0 && !story.findings.some((f) => f.id === "cities")
  );
  if (citySplit && citySplit.top_cities.length > 0 && !story.findings.some((f) => f.id === "cities")) {
    sectionTitle("3. Cities Summary");
    kvLine(
      "Top Cities:",
      citySplit.top_cities
        .slice(0, 8)
        .map((c) => `${c.city} (${c.count.toLocaleString()}, ${c.pct}%)`)
        .join(", ")
    );
  } else if (cityCategories.length > 0) {
    const cityCat = cityCategories.find((c) => c.column.toLowerCase().includes("city"));
    if (cityCat) {
      sectionTitle("3. Cities Summary");
      kvLine(
        `${cityCat.column}:`,
        cityCat.values
          .slice(0, 8)
          .map((v) => `${v.label} (${v.count.toLocaleString()})`)
          .join(", ")
      );
    }
  }

  // 4. Data & Sheets Overview
  sectionTitle(
    citySplit && !story.findings.some((f) => f.id === "cities")
      ? "4. Sheets & Data Quality"
      : "3. Sheets & Data Quality"
  );
  const kpis = overview.kpis;
  kvLine(
    "Missing Values:",
    `${kpis.missing_cells.toLocaleString()} cells (${kpis.missing_pct}%)`
  );
  kvLine("Duplicate Rows:", kpis.duplicate_rows.toLocaleString());

  ensureSpace(12);
  y += 2;
  const colX = [margin, margin + 72, margin + 94, margin + 114, margin + 138, margin + 160];
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, y - 4, maxContentWidth, 6, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(15, 23, 42);
  doc.text("Sheet / Table", colX[0] + 1, y);
  doc.text("Rows", colX[1], y);
  doc.text("Cols", colX[2], y);
  doc.text("Missing", colX[3], y);
  doc.text("Dups", colX[4], y);
  doc.text("Status", colX[5], y);
  y += 5.5;

  const maskedCols: ColumnSchema[] = Object.values(schema.tables).flat();
  const hasMasked = maskedCols.some((c) => c.mask_by_default || c.type === "personal_data");

  doc.setFont("helvetica", "normal");
  for (const t of overview.table_summaries.slice(0, 25)) {
    ensureSpace(6);
    doc.text(scrubPiiAndUnicode(t.table).slice(0, 38), colX[0] + 1, y);
    doc.text(t.row_count.toLocaleString(), colX[1], y);
    doc.text(String(t.column_count), colX[2], y);
    doc.text(`${t.missing_pct}%`, colX[3], y);
    doc.text(String(t.duplicate_rows), colX[4], y);
    doc.text(t.excluded_rollup ? "Summary sheet" : "Included", colX[5], y);
    y += 5;
  }

  if (hasMasked) {
    y += 3;
    ensureSpace(6);
    doc.setFont("helvetica", "italic");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text("Personal columns (names, emails, phones, student IDs) remain masked in this report.", margin, y);
  }

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    drawHeaderFooter(p, totalPages);
  }

  return new Uint8Array(doc.output("arraybuffer"));
}

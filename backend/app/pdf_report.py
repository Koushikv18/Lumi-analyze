"""PDF report generator with strict PII masking and Latin-1 text sanitization."""

from __future__ import annotations

import datetime
import re
from typing import Any, Dict, List

from fpdf import FPDF

from .security import mask_email, mask_name, mask_personal_value, mask_phone, mask_student_id

EMAIL_ANY_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
# Match formatted phone numbers (+country, parentheses, or space/dash groups) without catching 13-digit ISBNs/order IDs
PHONE_ANY_RE = re.compile(r"(?<!\d)(?:\+\d{1,3}[\s\-]?\(?\d{2,4}\)?[\s\-]?\d{3,5}[\s\-]?\d{3,5}|\(\d{3,5}\)[\s\-]?\d{3,5}[\s\-]?\d{3,5})(?!\d)")
USN_ANY_RE = re.compile(r"\b[0-9][A-Za-z]{2}\d{2}[A-Za-z]{2,3}\d{2,4}\b")


def _scrub_pii_and_unicode(text: Any) -> str:
    """Mask any email, phone, or student ID/USN substrings and normalize text for built-in PDF fonts."""
    s = str(text) if text is not None else ""
    s = EMAIL_ANY_RE.sub(lambda m: mask_email(m.group(0)), s)
    s = PHONE_ANY_RE.sub(lambda m: mask_phone(m.group(0)), s)
    s = USN_ANY_RE.sub(lambda m: mask_student_id(m.group(0)), s)
    replacements = {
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
    }
    for src, dst in replacements.items():
        s = s.replace(src, dst)
    # Encode/decode latin-1 safely so arbitrary Unicode never crashes fpdf2 core fonts
    return s.encode("latin-1", errors="replace").decode("latin-1")


class ReportPDF(FPDF):
    def header(self) -> None:
        self.set_font("Helvetica", "B", 10)
        self.set_text_color(79, 70, 229)
        self.cell(0, 8, "Lumi-Analyze Report (PII Masked)", new_x="LMARGIN", new_y="NEXT")
        self.set_draw_color(226, 232, 240)
        self.line(10, self.get_y(), 200, self.get_y())
        self.ln(3)

    def footer(self) -> None:
        self.set_y(-13)
        self.set_font("Helvetica", "I", 8)
        self.set_text_color(100, 116, 139)
        self.cell(0, 8, f"Page {self.page_no()}/{{nb}} - Generated locally", align="C")


def _section_title(pdf: ReportPDF, title: str) -> None:
    pdf.ln(3)
    pdf.set_font("Helvetica", "B", 12)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(0, 8, _scrub_pii_and_unicode(title), new_x="LMARGIN", new_y="NEXT")
    pdf.set_draw_color(203, 213, 225)
    pdf.line(10, pdf.get_y(), 200, pdf.get_y())
    pdf.ln(2)


def _kv_line(pdf: ReportPDF, label: str, value: Any) -> None:
    pdf.set_font("Helvetica", "B", 9)
    pdf.set_text_color(51, 65, 85)
    pdf.cell(52, 6, _scrub_pii_and_unicode(label), new_x="RIGHT")
    pdf.set_font("Helvetica", "", 9)
    pdf.set_text_color(15, 23, 42)
    pdf.multi_cell(0, 6, _scrub_pii_and_unicode(value), new_x="LMARGIN", new_y="NEXT")


def generate_pdf_report(
    filename: str,
    file_format: str,
    schema: Dict[str, Any],
    overview: Dict[str, Any],
    event_insights: Dict[str, Any],
) -> bytes:
    """Render an analysis summary PDF with emails and phone numbers masked."""
    pdf = ReportPDF()
    pdf.alias_nb_pages()
    pdf.set_auto_page_break(auto=True, margin=16)
    pdf.add_page()

    # Title block
    pdf.set_font("Helvetica", "B", 16)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(0, 9, _scrub_pii_and_unicode(f"Analysis Report: {filename}"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 9)
    pdf.set_text_color(100, 116, 139)
    generated_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    pdf.cell(
        0,
        6,
        f"Format: {file_format} | Generated: {generated_at} | Names, Emails, Phones & Student IDs Masked",
        new_x="LMARGIN",
        new_y="NEXT",
    )

    # 1. Overview KPIs
    kpis = overview["kpis"]
    _section_title(pdf, "1. Dataset Overview")
    _kv_line(pdf, "Active Tables:", f"{kpis['active_table_count']} of {kpis['total_table_count']}")
    _kv_line(pdf, "Total Rows (Active):", f"{kpis['total_rows']:,}")
    _kv_line(pdf, "Missing Cells:", f"{kpis['missing_cells']:,} ({kpis['missing_pct']}%)")
    _kv_line(pdf, "Exact Duplicate Rows:", f"{kpis['duplicate_rows']:,}")
    if overview.get("excluded_rollups"):
        _kv_line(pdf, "Excluded Rollups:", ", ".join(overview["excluded_rollups"]))

    # Per-table breakdown (top 30 tables)
    pdf.ln(2)
    pdf.set_font("Helvetica", "B", 8)
    pdf.set_fill_color(241, 245, 249)
    pdf.cell(75, 6, "Table", border=1, fill=True)
    pdf.cell(25, 6, "Rows", border=1, align="R", fill=True)
    pdf.cell(20, 6, "Cols", border=1, align="R", fill=True)
    pdf.cell(25, 6, "Missing %", border=1, align="R", fill=True)
    pdf.cell(25, 6, "Dups", border=1, align="R", fill=True)
    pdf.cell(20, 6, "Status", border=1, align="C", fill=True, new_x="LMARGIN", new_y="NEXT")

    pdf.set_font("Helvetica", "", 8)
    for t in overview.get("table_summaries", [])[:30]:
        pdf.cell(75, 5.5, _scrub_pii_and_unicode(t["table"])[:42], border=1)
        pdf.cell(25, 5.5, f"{t['row_count']:,}", border=1, align="R")
        pdf.cell(20, 5.5, str(t["column_count"]), border=1, align="R")
        pdf.cell(25, 5.5, f"{t['missing_pct']}%", border=1, align="R")
        pdf.cell(25, 5.5, str(t["duplicate_rows"]), border=1, align="R")
        status = "Rollup" if t.get("excluded_rollup") else "Active"
        pdf.cell(20, 5.5, status, border=1, align="C", new_x="LMARGIN", new_y="NEXT")

    # 2. Schema & Relationships
    _section_title(pdf, "2. Detected Schema & Relationships")
    type_counts: Dict[str, int] = {}
    for cols in schema.get("tables", {}).values():
        for c in cols:
            type_counts[c["type"]] = type_counts.get(c["type"], 0) + 1
    _kv_line(
        pdf,
        "Column Types:",
        ", ".join(f"{k}: {v}" for k, v in sorted(type_counts.items())),
    )
    rels: List[Dict[str, Any]] = schema.get("relationships", [])
    _kv_line(pdf, "Relationships Found:", str(len(rels)))
    for rel in rels[:8]:
        pdf.set_font("Helvetica", "", 8)
        pdf.multi_cell(
            0,
            5,
            _scrub_pii_and_unicode(f"- [{rel['type']}] {rel['description']}"),
            new_x="LMARGIN",
            new_y="NEXT",
        )

    # 3. Numeric Distributions & Top Categories
    if overview.get("numeric_distributions"):
        _section_title(pdf, "3. Numeric Distributions")
        for d in overview["numeric_distributions"][:6]:
            _kv_line(
                pdf,
                f"{d['table']}.{d['column']}:",
                f"n={d['count']:,}, min={d['min']}, median={d['median']}, mean={d['mean']}, max={d['max']}",
            )

    if overview.get("top_categories"):
        _section_title(pdf, "4. Top Categories")
        # Build set of column names that are marked mask_by_default or personal_data
        masked_col_names = {
            c["column"].lower(): c
            for cols in schema.get("tables", {}).values()
            for c in cols
            if c.get("mask_by_default") or c.get("type") == "personal_data"
        }
        for cat in overview["top_categories"][:5]:
            col_meta = masked_col_names.get(cat["column"].lower())
            if col_meta:
                if col_meta.get("pii_subtype") == "name":
                    vals_str = [f"{mask_name(v['label'])} ({v['count']})" for v in cat["values"][:5]]
                elif col_meta.get("semantic_role") == "student_id":
                    vals_str = [f"{mask_student_id(v['label'])} ({v['count']})" for v in cat["values"][:5]]
                else:
                    vals_str = [f"{mask_personal_value(v['label'], cat['column'])} ({v['count']})" for v in cat["values"][:5]]
                top_str = ", ".join(vals_str)
            else:
                top_str = ", ".join(
                    f"{mask_personal_value(v['label'], cat['column'])} ({v['count']})"
                    for v in cat["values"][:5]
                )
            unrev = cat.get("unreviewed_count") or 0
            label_suffix = f" ({unrev} unreviewed)" if unrev > 0 else ""
            _kv_line(pdf, f"{cat['column']}{label_suffix}:", top_str)

    # 4. Event Insights (when supported)
    if event_insights.get("is_event_dataset"):
        _section_title(pdf, "5. Event Insights (Adaptive)")
        rpe = event_insights.get("registrations_per_event")
        if rpe:
            _kv_line(
                pdf,
                "Registrations:",
                f"{rpe['total_registrations']:,} across {rpe['total_events']} events"
                + (
                    f" ({rpe['total_distinct_ids']:,} distinct IDs)"
                    if rpe.get("total_distinct_ids")
                    else ""
                ),
            )
            top_ev = ", ".join(f"{e['event']} ({e['registrations']})" for e in rpe["events"][:8])
            _kv_line(pdf, "Top Events:", top_ev)

        rot = event_insights.get("registrations_over_time")
        peak = event_insights.get("peak_periods")
        if rot and peak:
            _kv_line(
                pdf,
                "Timeline:",
                f"{rot['min_date']} to {rot['max_date']} ({rot['granularity']}); busiest weekday: {peak['busiest_weekday']}",
            )

        rep = event_insights.get("repeat_attendees")
        if rep:
            _kv_line(
                pdf,
                "Repeat Attendees:",
                f"{rep['repeat_attendees']:,} of {rep['unique_attendees']:,} unique ({rep['repeat_rate_pct']}%) matched by {rep['matched_by']}",
            )
            if rep.get("top_repeat_attendees"):
                sample_rep = ", ".join(
                    f"{r['masked_id']} ({r['event_count']} events)"
                    for r in rep["top_repeat_attendees"][:5]
                )
                _kv_line(pdf, "Top Repeat (Masked):", sample_rep)

        cs = event_insights.get("college_split")
        if cs:
            top_c = ", ".join(f"{c['college']} ({c['count']})" for c in cs["top_colleges"][:6])
            unrev_c = cs.get("unreviewed_count") or 0
            if unrev_c > 0:
                top_c += f" [{unrev_c} unreviewed variants]"
            _kv_line(pdf, "Top Colleges:", top_c)

        ds = event_insights.get("department_split")
        if ds:
            top_d = ", ".join(f"{d['department']} ({d['count']})" for d in ds["departments"][:6])
            _kv_line(pdf, "Departments:", top_d)

        att = event_insights.get("attendance_conversion")
        if att:
            _kv_line(
                pdf,
                "Attendance Rate:",
                f"{att['attendance_rate_pct']}% ({att['attended']:,} attended / {att['attended'] + att['absent']:,} marked)",
            )

        pay = event_insights.get("payment_conversion")
        if pay:
            rev = f", revenue={pay['total_revenue']:,}" if pay.get("total_revenue") is not None else ""
            _kv_line(
                pdf,
                "Payment Conversion:",
                f"{pay['conversion_rate_pct']}% ({pay['paid']:,} paid / {pay['total_records']:,}{rev})",
            )

    out = pdf.output()
    return bytes(out) if isinstance(out, (bytes, bytearray)) else out.encode("latin-1")

# Lumi-Analyze

A local-first web application for inspecting and analyzing event registration databases and arbitrary tabular datasets (`.csv`, `.xlsx`, `.sqlite` / `.db` / `.sqlite3`).

## Stack

- **Backend:** Python, FastAPI, DuckDB, pandas, openpyxl, fpdf2
- **Frontend:** Next.js (TypeScript), Tailwind CSS, Recharts

## Features

1. **Secure Local Upload:** Supports CSV, multi-sheet Excel (`.xlsx`), and SQLite databases with clear errors for invalid, empty, or malformed files.
2. **Automatic Schema & Relationship Detection:** Classifies columns as `id`, `date`, `category`, `number`, `text`, or `personal_data` (emails, phones, names), detects foreign keys, shared entities, and rollup/subset tables, and lets you override any classification or relationship.
3. **Automatic Overview Dashboard:** Row counts, missing value profile, exact duplicate detection, numeric histograms, time-series trends (when date columns exist), and top categories powered by local DuckDB queries.
4. **Adaptive Event Insights:** Automatically surfaces registrations per event, registrations over time, peak sign-up periods, repeat attendees across events, college/department splits, and attendance/payment conversion when matching columns exist—and hides any panel the dataset does not support.
5. **Table Explorer:** Filter, search, sort, and group-by (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`) with emails and phone numbers masked by default.
6. **PDF Report Export:** One-click downloadable PDF summary with PII masked by default.

## Privacy & Security Guarantees

- **Zero hardcoded schema:** All table, column, and panel logic derives from automatic schema detection and user overrides.
- **PII masking by default:** Emails and phone numbers are masked in the UI, repeat-attendee summaries, and PDF exports by default.
- **100% local processing:** No uploaded data leaves your machine.
- **Untrusted upload hardening:** 50 MB file size limit, magic-byte validation, SQLite opened strictly read-only (`?mode=ro` + `PRAGMA query_only = ON`) without executing uploaded SQL, and automatic upload cleanup when a session ends or expires.

## Setup & Running Locally

### 1. Backend (FastAPI + DuckDB)

```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend (Next.js)

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` in your browser. Set `NEXT_PUBLIC_API_BASE` if running the backend on a non-default URL.

## Running Tests

```bash
cd backend
pytest -v
```

Tests cover file upload validation, read-only SQLite ingestion, schema classification, relationship inference, overview metrics, adaptive event insights, DuckDB table explorer queries, PII masking, PDF export, a synthetic unrelated retail SQLite database, and direct count parity checks against `data/EVENTS.xlsx` (when present).

# Lumi-Analyze

A 100% browser-only web application for inspecting and analyzing event registration workbooks and arbitrary tabular datasets (`.csv`, `.xlsx`, `.json`, `.parquet`, `.sqlite` / `.db` / `.sqlite3`) using DuckDB-WASM inside a dedicated Web Worker. Zero server uploads and ready to deploy on Vercel.

## Stack

- **Framework:** Next.js 15, React 19, TypeScript, Tailwind CSS, Recharts
- **In-Browser Engine:** DuckDB-WASM (`@duckdb/duckdb-wasm` in a Web Worker), `sql.js` (SQLite), `hyparquet` (Apache Parquet), SheetJS (`xlsx`), PapaParse, `js-yaml`, `jspdf`
- **Tests:** Vitest

## Features

1. **Browser-Only Multi-Format Ingestion:** Supports CSV (with delimiter, encoding, decimal comma, and day-first date detection + interactive preview), multi-sheet Excel (`.xlsx` with banner skipping and block team-ID forward-fill), JSON/JSONL, Apache Parquet, and SQLite (via `sql.js` reading declared tables, views, primary keys, and foreign keys). Includes live progress reporting and device-memory file size checks.
2. **Automatic Schema & Relationship Detection:** Prioritizes declared primary/foreign keys and views, classifies columns using name + value analysis (`id`, `date`, `category`, `number`, `text`, `personal_data`) while protecting ISBNs/order numbers/long IDs from false phone detection, and lets you override types or relationships locally.
3. **5-Stage Organization/College Name Resolver:** Normalizes initials/abbreviations/cities, matches editable YAML aliases + saved user review decisions, resolves unambiguous acronyms (never guessing ambiguous ones like `BIT`/`RIT`), performs guarded fuzzy matching, and learns USN prefix evidence to support or flag conflicts.
4. **Automatic Overview & Adaptive Event Insights:** KPIs, duplicate/missing-value profiles, numeric histograms, time trends, canonical categories, registrations per event, repeat attendees (masked), attendance conversion, payment conversion, and rollup exclusion. Unsupported event panels remain hidden for non-event datasets.
5. **DuckDB-WASM Table Explorer & PDF Export:** Parameterized filter, search, sort, and group-by (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX` — blocking non-count aggregations on masked/personal columns when PII masking is on), plus client-side PDF report generation via `jsPDF` with emails, phones, names, and student IDs masked.
6. **One-Click Synthetic Demo Dataset:** Loads an in-memory multi-sheet synthetic workbook directly in the browser with zero real data.

## Privacy Guarantees

- **In-memory data only:** Uploaded files and rows stay strictly inside browser worker memory and are discarded on reset/tab close.
- **Metadata-only persistence:** Only your organization review decisions (`aliases.yaml`) and structural schema overrides are saved in `localStorage` — never row values or PII.
- **Zero external requests:** DuckDB-WASM and `sql.js` WASM assets are copied into `public/` at install/build time (`scripts/copy-wasm.mjs`) so no CDN requests or external extension downloads occur at runtime.

## Setup & Running Locally

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

## Running Tests & Production Build

```bash
cd frontend
npm test
npm run build
```

## Deploying to Vercel

- **Framework Preset:** Next.js
- **Root Directory:** `frontend`
- **Build Command:** `npm run build` (default; runs `node scripts/copy-wasm.mjs && next build`)
- **Output Directory:** `.next` (default)

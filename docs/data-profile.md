# Data Profile: `EVENTS.xlsx`

> **Location note:** The `data/` directory does not currently exist in the repository. The database file was found at the repository root: `EVENTS.xlsx` (`762,158` bytes). Before the first commit, `EVENTS.xlsx` should be moved into `data/` (or ignored alongside `data/` and upload directories in `.gitignore`).

## 1. Format & Workbook Structure

- **Format:** Microsoft Excel Workbook (`.xlsx`), 1 workbook, **27 worksheets** (`762,158` bytes).
- **Workbook Layout Quirks:**
  - **Offset Headers:** 25 of 27 sheets place an aggregate summary banner in **Row 1** (e.g., `total=...`, `RNSIT=...`, `External=...`) and the actual table header in **Row 2**, with data starting in **Row 3**.
  - **No Banner Row (`FORGED IN FIRE`):** Column headers appear directly in **Row 1**, with data starting in **Row 2**.
  - **Multi-Section Rollup Sheet (`Outside Bengaluru`):** Contains **6 merged-cell / single-cell section banners** (`HACKATHON`, `Zeroday Arena`, `Escape and Exploit`, `Data Decoded`, `Kill Switch Protocol`, `Turing Test`) and **no column header row**; rows start directly as data at Row 2.
  - **Sparse / Block-Grouped Team IDs:** On all event sheets, the Team/Participant ID (Column 1) is populated only on the **first row of each team block** and left blank for remaining teammates, with blank separator rows between teams.
  - **Trailing Empty Grid Formatting:** Excel `max_row` and `max_column` extend far beyond populated data (up to `1,463` rows and `29` columns), producing **9,771 blank rows** across the 26 event sheets and many empty `Column 1` / `Column 9..26` placeholders.

## 2. Tables (Worksheets), Row Counts & Team Counts

Across the **26 individual event sheets** (excluding the `Outside Bengaluru` rollup sheet):
- **Total non-empty data rows:** `3,429`
- **Total blank separator / trailing rows:** `9,771`
- **Total regex-matched Team/Participant IDs (`^[A-Za-z]{2,6}\d+`):** `1,121`
- **Total exact duplicate non-empty rows (within sheets):** `39`

| Sheet (Table) | Type | Header Row | Data Rows | Blank Rows | Distinct Regex Team IDs | Exact Dup Rows | Active Cols |
|---|---|---:|---:|---:|---:|---:|---:|
| `Outside Bengaluru` | Cross-event rollup | None (data at R2) | 219 | 0 | 56 | 0 | 7 |
| `Escape and Exploit` | Event | R2 | 124 | 238 | 32 | 3 | 7 |
| `Solaris X` | Event (multi-track) | R2 | 739 | 722 | 193 | 0 | 8 |
| `ZeroDay Arena` | Event | R2 | 109 | 93 | 36 | 0 | 7 |
| `Data Decoded` | Event | R2 | 58 | 1,024 | 29 | 0 | 6 |
| `Kill Switch Protocol` | Event | R2 | 64 | 95 | 31 | 1 | 6 |
| `Code Conundrum` | Event | R2 | 76 | 99 | 37 | 0 | 7 |
| `Tech Escape Quest` | Event | R2 | 177 | 52 | 45 | 0 | 7 |
| `Version Control Wars` | Event | R2 | 83 | 140 | 22 | 3 | 7 |
| `Reverse Image Prompting` | Event | R2 | 255 | 763 | 108 | 30 | 7 |
| `Electro-Quiz Circuitrix` | Event | R2 | 89 | 940 | 46 | 0 | 7 |
| `Turing Test` | Event | R2 | 108 | 53 | 52 | 1 | 7 |
| `Data-To-Dashboard SDG Edition` | Event | R2 | 82 | 129 | 32 | 0 | 6 |
| `Embedded Escape Room` | Event | R2 | 122 | 129 | 46 | 0 | 7 |
| `Innovatrium` | Event | R2 | 154 | 968 | 41 | 0 | 6 |
| `Bug Busters` | Event | R2 | 78 | 137 | 42 | 0 | 7 |
| `Robo Wars` | Event | R2 | 10 | 4 | 2 | 0 | 6 |
| `FORGED IN FIRE` | Event | R1 | 12 | 1 | 3 | 0 | 6 |
| `Design. Decide. Dominate` | Event | R2 | 99 | 52 | 25 | 0 | 7 |
| `Bridge It` | Event | R2 | 177 | 134 | 49 | 0 | 6 |
| `Electraforge` | Event | R2 | 89 | 27 | 22 | 0 | 6 |
| `BGMI` | Event | R2 | 203 | 139 | 51 | 0 | 6 |
| `RC Car Racing` | Event | R2 | 92 | 968 | 45 | 1 | 8 |
| `Biznova` | Event | R2 | 98 | 48 | 49 | 0 | 6 |
| `Valorant` | Event | R2 | 96 | 938 | 20 | 0 | 7 |
| `IOT Nexus` | Event | R2 | 73 | 1,013 | 20 | 0 | 6 |
| `Ideathon Arena` | Event | R2 | 162 | 865 | 43 | 0 | 6 |

## 3. Columns, Header Variants & Observed Types

Every event sheet follows the same core 6-column schema (7 columns on `Solaris X` and `Outside Bengaluru` due to `TRACK`), though exact header spellings and casing vary widely across sheets:

| Logical Role | Observed Header Variants Across Sheets | Detected Schema Class | Raw Excel / Python Cell Types | Notes |
|---|---|---|---|---|
| Team / Registration ID | `team id`, `Team_ID`, `TEAM_ID`, `Participant_ID`, `Participant ID`, `Participate ID`, `participate id` | **ID** | `str` | Populated on first row of each team block; some sheets mix status/track text into Col 1 (`done` in `Escape and Exploit` / `ZeroDay Arena`, `Track-*` in `Innovatrium`). |
| Track (2 sheets only) | `TRACK` (`Solaris X`), unnamed Col 2 (`Outside Bengaluru`) | **Category** | `str` | Populated on first row of each team block. `Solaris X` has 4 main tracks (plus 3 minor capitalization/encoding variants). |
| Participant Name | `Team Lead Name`, `Name`, `Participants name`, `participate names`, `Paerticipant Name` (typo) | **Personal Data** | `str` | Despite `Team Lead Name` in several headers, all teammate rows use this column. |
| Student / University ID | `USN`, `usn` | **ID / Personal Data** | `str`, `float` | Alphanumeric university seat numbers (some rows contain numeric values parsed as `float`). |
| Phone Number | `Phone`, `Phone Number`, `Phone number`, `phone number` | **Personal Data** | `str`, `int`, `float` | Numeric values sometimes stored as Excel floats/ints, sometimes formatted strings. |
| College / Institution | `College Name`, `College name`, `college name` | **Category** | `str` | High spelling/casing variation for the same institutions (e.g., `RNSIT` vs `RNS Institute of Technology`). |
| Email Address | `Email ID`, `EMAIL ID`, `Email`, `email`, `email id` | **Personal Data** | `str`, `float`, `int` | Contains non-email entries (`10-digit` phone numbers or `USN`-like strings) on some rows, notably `Bug Busters` (33 non-email entries) and `Reverse Image Prompting` (24 non-email entries). |
| Unstructured Notes (15 sheets) | `Notes`, `notes`, `Column 1`, `Column 2` | **Text / Number** | `str`, `float` | Sparse (<1–48% populated). Mixes 1-digit numbers (e.g., `Bug Busters`: 37, `Solaris X`: 35, `Embedded Escape Room`: 19) with occasional coordinator text remarks (payments, winner ranks, absences, teammate swaps). |

### Absent Column Types (Important for Dashboard Panels)
- **Dates / Timestamps:** **0 datetime cells** found anywhere in the workbook. Time-series registration trends and peak sign-up period panels cannot be computed from this workbook.
- **Structured Payment / Attendance Columns:** None. Although 1–2 rows in sparse `Notes`/`Column 1` cells mention ad-hoc payment or absence remarks, there are no structured attendance or payment status columns across the dataset.
- **Explicit Department Column:** None (though college institution is present, and standard VTU USNs encode branch codes structurally).

## 4. Relationships Across Tables

1. **Rollup Overlap (`Outside Bengaluru` ↔ Event Sheets):**
   - `Outside Bengaluru` is a subset view aggregating out-of-Bengaluru entries from 6 event sheets (`Solaris X` under `HACKATHON`, `ZeroDay Arena`, `Escape and Exploit`, `Data Decoded`, `Kill Switch Protocol`, and `Turing Test`).
   - **207 of 209** unique emails (`99.0%`) and **55 of 56** unique Team/Participant IDs (`98.2%`) in `Outside Bengaluru` match records in the 26 event sheets. Counting `Outside Bengaluru` together with the 26 event sheets would double-count these registrations.
2. **Repeat Attendees (Cross-Event Participation):**
   - Across the **26 event sheets**, there are **2,941 unique normalized emails** and **2,904 unique normalized USNs** over `3,429` data rows.
   - **313 unique emails** appear in **2 or more event sheets** (up to **5 events** for a single email).
   - **383 unique USNs** appear in **2 or more event sheets**.
3. **Team-to-Participant Hierarchy (Intra-Sheet):**
   - Team IDs follow an event-prefix convention (`SXDT`, `SXMCP`, `SXAG`, `SXDM`, `CYEE`, `CYZA`, `DSDD`, `DSKP`, `CSCC`, `CSTQ`, `CSVC`, `AIRP`, `EEEQ`, `AITT`, `ISDD`, `ECER`, `ECIN`, `ECBB`, `MERW`, `MEFF`, `CVDD`, `CVBT`, `EEEF`, `GMBG`, `MERC`, `MBBN`, `GMVA`, `MCIN`, `MCIA`, etc.) and link multi-row team members via forward-fill within contiguous blocks.

## 5. Missing Values & Data Quality Summary

- **Missing Column-1 Team IDs:** Expected on teammate rows (`546` blank ID cells in `Solaris X`, `152` in `BGMI`, etc.) because IDs are only entered on the team's first row; requires block-aware forward-fill (stopping at blank separator rows or non-ID markers).
- **Missing Core Fields (on non-empty rows):**
  - Most sheets have `0–3` missing values per column (`Name`, `USN`, `Phone`, `College`, `Email`).
  - Notable exceptions: `Reverse Image Prompting` (`25–27` missing cells across core fields due to sparse/partial rows) and `Outside Bengaluru` (`5` missing in `Col_3..Col_6` corresponding to section banner rows, plus `39` missing in `Col_7` where 6-column non-hackathon sections leave Col 7 empty).
- **Duplicates Within Event Sheets:**
  - **Exact duplicate non-empty rows:** `39` total (`30` in `Reverse Image Prompting`, `3` in `Escape and Exploit`, `3` in `Version Control Wars`, `1` in `Kill Switch Protocol`, `1` in `Turing Test`, `1` in `RC Car Racing`).
  - **Duplicate emails within the same sheet:** Highest in `BGMI` (`20`), `Reverse Image Prompting` (`15`), `Solaris X` (`9`), and `Valorant` (`9`).
  - **Malformed / shifted email cells (missing `@`):** `70+` cells across sheets, concentrated in `Bug Busters` (`33` numeric/phone values in the email column) and `Reverse Image Prompting` (`24` non-email strings/numbers in the email column).

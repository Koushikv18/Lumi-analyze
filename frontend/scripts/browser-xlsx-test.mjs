/**
 * Production browser test: starts Next.js production server, generates a compressed .xlsx
 * with mixed city spellings (Bangalore, Banglore, Bengaluru Urban, Bengaluru Rural, Mysore, Mysuru),
 * uploads it in headless Chrome, and asserts zero worker errors and correct clean city totals/filters.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import * as XLSX from "xlsx";

const FRONTEND_DIR = path.resolve(import.meta.dirname, "..");
const PORT = 3014;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const tmpXlsx = path.join(os.tmpdir(), `lumi-prod-test-${Date.now()}.xlsx`);
const wb = XLSX.utils.book_new();
const rows = [
  ["Team ID", "Name", "Email", "City", "College", "Event", "Fee"],
  ["T1", "Aarav Sharma", "aarav@example.edu", "Bangalore", "RNSIT", "Hackathon", 500],
  ["T2", "Diya Nair", "diya@example.edu", "Banglore", "R.N.S. Inst of Tech", "Hackathon", 500],
  ["T3", "Rohan Verma", "rohan@example.edu", "Bengaluru Urban", "BMSCE", "Hackathon", 500],
  ["T4", "Sneha Rao", "sneha@example.edu", "Bengaluru Rural", "BMSIT", "Workshop", 300],
  ["T5", "Vikram K", "vikram@example.edu", "Mysore", "DSCE", "Workshop", 300],
  ["T6", "Meera Iyer", "meera@example.edu", "Mysuru, Karnataka 570001", "RVCE", "Workshop", 300],
];
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Registrations");
fs.writeFileSync(tmpXlsx, XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }));

const server = spawn(
  process.execPath,
  [path.join(FRONTEND_DIR, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT)],
  { cwd: FRONTEND_DIR, stdio: "inherit" }
);

let browser;
try {
  await waitForServer(BASE_URL);
  const exe = findChromeExecutable();
  browser = await chromium.launch({
    ...(exe ? { executablePath: exe } : {}),
    headless: true,
  });

  const page = await browser.newPage();
  const consoleErrors = [];
  const externalRequests = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  page.on("request", (req) => {
    const u = req.url();
    if (!u.startsWith(BASE_URL) && !u.startsWith("blob:") && !u.startsWith("data:")) {
      externalRequests.push(u);
    }
  });

  await page.goto(BASE_URL, { waitUntil: "networkidle" });
  await page.locator('input[type="file"]').setInputFiles(tmpXlsx);

  // Wait for Story dashboard (must NOT fail with Corrupt or unreadable Excel error)
  await Promise.race([
    page.waitForSelector("text=Total registrations", { timeout: 25000 }),
    page.waitForSelector("div[role='alert'].border-rose-200", { timeout: 25000 }),
  ]);

  const alertText = await page.locator("div[role='alert'].border-rose-200").textContent().catch(() => null);
  assert.equal(alertText, null, `Unexpected upload error: ${alertText}`);

  // Verify Colleges -> Cities sub-tab merges Bangalore/Banglore/Bengaluru Urban -> Bengaluru, keeping Bengaluru Rural separate
  await page.getByRole("button", { name: /^Colleges/i }).click();
  await page.getByRole("button", { name: /^Cities/i }).click();
  await page.waitForSelector("text=Bengaluru Rural", { timeout: 10000 });
  const bengaluruRow = page.locator("tr", {
    has: page.locator("span", { hasText: /^Bengaluru$/ }),
  });
  const bengaluruRowText = await bengaluruRow.first().innerText();
  assert.ok(bengaluruRowText.includes("3"), `Expected 3 merged Bengaluru rows, got: ${bengaluruRowText}`);
  const ruralRow = page.locator("tr", {
    has: page.locator("span", { hasText: /^Bengaluru Rural$/ }),
  });
  const ruralRowText = await ruralRow.first().innerText();
  assert.ok(ruralRowText.includes("1"), `Expected separate Bengaluru Rural row (1), got: ${ruralRowText}`);

  // Verify Data -> Row Explorer displays clean city names and supports searching/filtering by Bengaluru
  await page.getByRole("button", { name: /^Data$/i }).click();
  await page.waitForSelector("table tbody tr", { timeout: 15000 });
  await page.getByPlaceholder("Search across columns...").fill("Bengaluru");
  await page.waitForTimeout(400);
  const explorerFooter = await page.locator("text=/\\d+ rows · Page/").textContent();
  // Matches 3 "Bengaluru" + 1 "Bengaluru Rural" = 4 rows
  assert.ok(explorerFooter?.includes("4 rows"), `Expected 4 matching rows, got: ${explorerFooter}`);

  assert.deepEqual(externalRequests, [], `Unexpected external requests: ${externalRequests.join(", ")}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(", ")}`);

  console.log("[browser-xlsx-test] PASS: compressed .xlsx uploaded cleanly, cities merged safely, zero console/network errors.");
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
  try {
    fs.unlinkSync(tmpXlsx);
  } catch {
    // ignore
  }
}

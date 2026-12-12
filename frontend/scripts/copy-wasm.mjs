import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

function copyFiles(srcDir, destDir, files) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of files) {
    const src = path.join(srcDir, file);
    const dest = path.join(destDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    } else {
      console.warn(`[copy-wasm] Missing optional asset: ${src}`);
    }
  }
}

const duckdbDist = path.join(root, "node_modules", "@duckdb", "duckdb-wasm", "dist");
const sqljsDist = path.join(root, "node_modules", "sql.js", "dist");

copyFiles(duckdbDist, path.join(root, "public", "duckdb"), [
  "duckdb-mvp.wasm",
  "duckdb-browser-mvp.worker.js",
  "duckdb-eh.wasm",
  "duckdb-browser-eh.worker.js",
]);

copyFiles(sqljsDist, path.join(root, "public", "sqljs"), [
  "sql-wasm.wasm",
  "sql-wasm-browser.wasm",
]);

console.log("[copy-wasm] Copied DuckDB-WASM and sql.js assets to public/");

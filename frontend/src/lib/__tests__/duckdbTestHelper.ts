import path from "node:path";
import * as duckdbNode from "@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs";
import { DuckDBSession } from "../engine/duckdbEngine";

export async function createTestDuckDBSession(): Promise<DuckDBSession> {
  const distDir = path.resolve(__dirname, "../../../node_modules/@duckdb/duckdb-wasm/dist");
  const bundles = {
    mvp: {
      mainModule: path.join(distDir, "duckdb-mvp.wasm"),
      mainWorker: path.join(distDir, "duckdb-node-mvp.worker.cjs"),
    },
    eh: {
      mainModule: path.join(distDir, "duckdb-eh.wasm"),
      mainWorker: path.join(distDir, "duckdb-node-eh.worker.cjs"),
    },
  };
  const db = await duckdbNode.createDuckDB(
    bundles,
    new duckdbNode.VoidLogger(),
    duckdbNode.NODE_RUNTIME
  );
  await db.instantiate(() => {});
  db.open({});
  const conn = db.connect();
  return new DuckDBSession(db as never, conn as never);
}

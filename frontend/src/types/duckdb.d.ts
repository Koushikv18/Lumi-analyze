declare module "@duckdb/browser-blocking" {
  import type { DuckDBBindings } from "@duckdb/duckdb-wasm/dist/types/src/bindings/bindings_interface";
  import type { DuckDBRuntime } from "@duckdb/duckdb-wasm/dist/types/src/bindings/runtime";
  import type { Logger } from "@duckdb/duckdb-wasm/dist/types/src/log";
  import type { DuckDBBundles } from "@duckdb/duckdb-wasm/dist/types/src/platform";

  export class VoidLogger implements Logger {
    log(entry: never): void;
  }
  export type { DuckDBBundles, DuckDBBindings };
  export const BROWSER_RUNTIME: DuckDBRuntime;
  export function createDuckDB(
    bundles: DuckDBBundles,
    logger: Logger,
    runtime: DuckDBRuntime
  ): Promise<DuckDBBindings>;
}

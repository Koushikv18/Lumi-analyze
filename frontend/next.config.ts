import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      crypto: false,
    };
    config.resolve.alias = {
      ...config.resolve.alias,
      "@duckdb/browser-blocking": path.resolve(
        process.cwd(),
        "node_modules/@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs"
      ),
    };
    return config;
  },
};

export default nextConfig;

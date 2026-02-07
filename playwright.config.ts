import { defineConfig } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Load local env files explicitly for E2E, independent of runtime auto-loading behavior.
loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000",
    trace: "on-first-retry",
  },
  reporter: [["list"]],
});

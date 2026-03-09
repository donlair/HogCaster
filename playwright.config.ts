import { defineConfig } from "@playwright/test";
import "varlock/auto-load";
import { getEnv } from "./src/lib/config";

const env = getEnv();

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: env.E2E_BASE_URL,
    trace: "on-first-retry",
  },
  reporter: [["list"]],
});

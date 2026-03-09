import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./server";

process.env.HOME = path.join(process.cwd(), ".varlock-home");
process.env.VARLOCK_TELEMETRY_DISABLED = "1";
fs.mkdirSync(process.env.HOME, { recursive: true });

process.env.NODE_ENV ??= "test";
process.env.APP_URL ??= "https://app.example.com";
process.env.SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-service-role-key";
process.env.INNGEST_EVENT_KEY ??= "test-event-key";
process.env.INNGEST_SIGNING_KEY ??= "test-signing-key";
process.env.CSRF_SECRET ??= "test-csrf-secret";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

import "varlock/auto-load";
import { z } from "zod";

const httpUrlScheme = (url: string) => /^https?:\/\//.test(url);

function trimString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function numberFromEnv(fallback: number) {
  return z.preprocess((value) => trimString(value) ?? String(fallback), z.coerce.number());
}

const optionalString = z.preprocess(trimString, z.string().min(1).optional());
const optionalHttpUrl = z.preprocess(
  trimString,
  z.string().url().refine(httpUrlScheme, "Must be http or https").optional()
);

const runtimeEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: numberFromEnv(3000).pipe(z.number().int().positive()),
  APP_URL: optionalHttpUrl,
  APP_VERSION: z.preprocess((value) => trimString(value) ?? "0.1.0", z.string().min(1)),
  SUPABASE_URL: optionalHttpUrl,
  SUPABASE_ANON_KEY: optionalString,
  SUPABASE_SERVICE_ROLE_KEY: optionalString,
  SUPABASE_WEBHOOK_KEY: optionalString,
  INNGEST_EVENT_KEY: optionalString,
  INNGEST_SIGNING_KEY: optionalString,
  INNGEST_DEV_SERVER_URL: optionalHttpUrl,
  CSRF_SECRET: z.preprocess((value) => trimString(value) ?? "dev-csrf-secret", z.string().min(1)),
  RESEND_WEBHOOK_SECRET: optionalString,
  SECRET_PROVIDER: z.enum(["supabase_vault", "encrypted_db"]).default("supabase_vault"),
  SECRET_ENCRYPTION_KEY: optionalString,
  UPSTASH_REDIS_REST_URL: optionalHttpUrl,
  UPSTASH_REDIS_REST_TOKEN: optionalString,
  INNGEST_SEND_BATCH_CONCURRENCY: numberFromEnv(10).pipe(z.number().int().positive()),
  INNGEST_SEND_BATCH_THROTTLE_LIMIT: numberFromEnv(5).pipe(z.number().int().positive()),
  INNGEST_SEND_BATCH_THROTTLE_PERIOD: z.preprocess((value) => trimString(value) ?? "1s", z.string().min(1)),
  E2E_BASE_URL: z.preprocess((value) => trimString(value) ?? "http://127.0.0.1:3000", z.string().url()),
  E2E_APP_EMAIL: optionalString,
  E2E_APP_PASSWORD: optionalString,
  E2E_BROADCAST_ID: optionalString,
  E2E_WEBHOOK_SECRET: optionalString,
  E2E_RESEND_EMAIL_ID: optionalString,
  RESEND_E2E_API_KEY: optionalString,
  RESEND_E2E_FROM: optionalString,
  RESEND_E2E_TO: optionalString,
  LOAD_TOTAL_SENDS: numberFromEnv(50_000).pipe(z.number().int().positive()),
  LOAD_WORKERS: numberFromEnv(10).pipe(z.number().int().positive()),
  LOAD_CLAIM_LIMIT: numberFromEnv(100).pipe(z.number().int().positive()),
  LOAD_FAILURE_RATE: numberFromEnv(0).pipe(z.number().nonnegative()),
  LOAD_DB_CONFIRM: z.preprocess((value) => trimString(value) ?? "", z.string()).transform((value) => value === "yes"),
  LOAD_DB_TOTAL_SENDS: numberFromEnv(50_000).pipe(z.number().int().positive()),
  LOAD_DB_WORKERS: numberFromEnv(10).pipe(z.number().int().positive()),
  LOAD_DB_CLAIM_LIMIT: numberFromEnv(100).pipe(z.number().int().positive()),
  POSTHOG_API_KEY: optionalString,
  POSTHOG_INSTANCE_URL: optionalHttpUrl,
  POSTHOG_PROJECT_ID: optionalString,
  SUPABASE_JWT_SECRET: optionalString,
  JWT_EXPIRY_DAYS: numberFromEnv(365).pipe(z.number().int().positive()),
  OP_TOKEN: optionalString,
  OP_ACCOUNT: optionalString
});

const appConfigSchema = runtimeEnvSchema.extend({
  APP_URL: z.string().url().refine(httpUrlScheme, "Must be http or https"),
  SUPABASE_URL: z.string().url().refine(httpUrlScheme, "Must be http or https"),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1)
});

export type RuntimeEnv = z.infer<typeof runtimeEnvSchema>;
export type AppConfig = z.infer<typeof appConfigSchema>;

export function parseEnv(env: Record<string, string | undefined> = process.env): RuntimeEnv {
  return runtimeEnvSchema.parse(env);
}

export function parseConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return appConfigSchema.parse(parseEnv(env));
}

let cachedEnv: RuntimeEnv | undefined;
let cachedConfig: AppConfig | undefined;

export function getEnv(): RuntimeEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv();
  }

  return cachedEnv;
}

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = parseConfig();
  }

  return cachedConfig;
}

export function resetConfigForTests(): void {
  cachedEnv = undefined;
  cachedConfig = undefined;
}

import { z } from "zod";

const httpUrlScheme = (url: string) => /^https?:\/\//.test(url);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().refine(httpUrlScheme, "Must be http or https"),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_WEBHOOK_KEY: z.string().min(1).optional(),
  CSRF_SECRET: z.string().min(1).default("dev-csrf-secret")
});

export type AppConfig = z.infer<typeof envSchema>;

export function parseConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return envSchema.parse(env);
}

let cachedConfig: AppConfig | undefined;

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = parseConfig();
  }

  return cachedConfig;
}

export function resetConfigForTests(): void {
  cachedConfig = undefined;
}

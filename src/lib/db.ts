import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getConfig } from "@/lib/config";

export function createDbClient(): SupabaseClient {
  const config = getConfig();

  return createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

export function createWebhookDbClient(): SupabaseClient | null {
  const config = getConfig();
  if (!config.SUPABASE_WEBHOOK_KEY) {
    return null;
  }
  return createClient(
    config.SUPABASE_URL,
    config.SUPABASE_WEBHOOK_KEY,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    }
  );
}

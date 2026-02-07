import type { SupabaseClient } from "@supabase/supabase-js";
import { createDbClient } from "@/lib/db";
import { inngest } from "@/inngest/client";

export interface PurgeCounts {
  broadcast_sends: number;
  webhook_events: number;
  soft_bounces: number;
}

export async function purgeExpiredData(db: SupabaseClient, now: Date = new Date()): Promise<PurgeCounts> {
  const broadcastCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const webhookCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const softBounceCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [broadcastResult, webhookResult, softBounceResult] = await Promise.all([
    db.from("broadcast_sends").delete().lt("created_at", broadcastCutoff).select("id", { count: "exact" }),
    db.from("webhook_events").delete().lt("processed_at", webhookCutoff).select("id", { count: "exact" }),
    db.from("soft_bounces").delete().lt("bounced_at", softBounceCutoff).select("id", { count: "exact" })
  ]);

  return {
    broadcast_sends: broadcastResult.count ?? 0,
    webhook_events: webhookResult.count ?? 0,
    soft_bounces: softBounceResult.count ?? 0
  };
}

export const purgeExpiredDataFunction = inngest.createFunction(
  {
    id: "purge-expired-data",
    cron: "0 3 * * *"
  },
  async () => {
    const db = createDbClient();
    const purged = await purgeExpiredData(db);

    return {
      ok: true,
      purged
    };
  }
);

import type { SupabaseClient } from "@supabase/supabase-js";
import { createDbClient } from "../../lib/db";
import { T } from "../../lib/db-schema";
import { inngest } from "../client";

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
    db.from(T.BROADCAST_SENDS).delete().lt("created_at", broadcastCutoff).select("id"),
    db.from(T.WEBHOOK_EVENTS).delete().lt("processed_at", webhookCutoff).select("id"),
    db.from(T.SOFT_BOUNCES).delete().lt("bounced_at", softBounceCutoff).select("id")
  ]);

  return {
    broadcast_sends: broadcastResult.data?.length ?? 0,
    webhook_events: webhookResult.data?.length ?? 0,
    soft_bounces: softBounceResult.data?.length ?? 0
  };
}

export const purgeExpiredDataFunction = inngest.createFunction(
  {
    id: "purge-expired-data",
  },
  { cron: "0 3 * * *" },
  async () => {
    const db = createDbClient();
    const purged = await purgeExpiredData(db);

    return {
      ok: true,
      purged
    };
  }
);

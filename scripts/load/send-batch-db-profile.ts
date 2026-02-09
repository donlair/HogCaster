import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { F, T } from "../../src/lib/db-schema";

interface Config {
  totalSends: number;
  workers: number;
  claimLimit: number;
  runConfirmed: boolean;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadConfig(): Config {
  return {
    totalSends: Math.max(1, Math.floor(envNumber("LOAD_DB_TOTAL_SENDS", 50_000))),
    workers: Math.max(1, Math.floor(envNumber("LOAD_DB_WORKERS", 10))),
    claimLimit: Math.max(1, Math.min(500, Math.floor(envNumber("LOAD_DB_CLAIM_LIMIT", 100)))),
    runConfirmed: process.env.LOAD_DB_CONFIRM === "yes"
  };
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value.trim();
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[index] ?? 0;
}

async function createBroadcast(db: SupabaseClient): Promise<string> {
  const result = await db
    .from(T.BROADCASTS)
    .insert({
      name: "DB Load Profile",
      subject: "Load Test",
      body_markdown: "Hello {{email}}",
      cohort_id: "load-cohort",
      from_email: "noreply@example.com",
      from_name: "Load Test",
      reply_to: "support@example.com",
      status: "sending"
    })
    .select("id")
    .single();

  if (result.error || !result.data) {
    throw new Error(`Failed to create broadcast: ${result.error?.message ?? "unknown"}`);
  }

  const id = (result.data as { id?: string }).id;
  if (!id) {
    throw new Error("Broadcast id missing after insert");
  }
  return id;
}

async function seedSends(db: SupabaseClient, broadcastId: string, total: number): Promise<void> {
  const chunkSize = 2_000;
  for (let offset = 0; offset < total; offset += chunkSize) {
    const count = Math.min(chunkSize, total - offset);
    const rows = Array.from({ length: count }, (_, i) => {
      const n = offset + i + 1;
      const email = `load${n}@example.com`;
      return {
        broadcast_id: broadcastId,
        recipient_email: email,
        status: "pending",
        idempotency_key: `${broadcastId}:${email}`
      };
    });

    const result = await db.from(T.BROADCAST_SENDS).insert(rows);
    if (result.error) {
      throw new Error(`Failed to seed broadcast_sends: ${result.error.message}`);
    }
  }
}

async function workerLoop(
  db: SupabaseClient,
  broadcastId: string,
  claimLimit: number,
  claimLatencies: number[],
  updateLatencies: number[]
): Promise<number> {
  let processed = 0;

  while (true) {
    const claimStarted = performance.now();
    const claim = await db.rpc(F.CLAIM_PENDING_BROADCAST_SENDS, {
      p_broadcast_id: broadcastId,
      p_limit: claimLimit
    });
    claimLatencies.push(performance.now() - claimStarted);

    if (claim.error) {
      throw new Error(`claim_pending_broadcast_sends failed: ${claim.error.message}`);
    }

    const rows = (claim.data ?? []) as Array<{ id: string }>;
    if (rows.length === 0) {
      return processed;
    }

    const ids = rows.map((row) => row.id);
    const updateStarted = performance.now();
    const update = await db
      .from(T.BROADCAST_SENDS)
      .update({
        status: "sent",
        sent_at: new Date().toISOString(),
        error: null
      })
      .in("id", ids);
    updateLatencies.push(performance.now() - updateStarted);

    if (update.error) {
      throw new Error(`Failed to update claimed rows: ${update.error.message}`);
    }

    processed += ids.length;
  }
}

async function cleanup(db: SupabaseClient, broadcastId: string): Promise<void> {
  await db.from(T.BROADCASTS).delete().eq("id", broadcastId);
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.runConfirmed) {
    console.log("Refusing to run DB load profile without confirmation.");
    console.log("Set LOAD_DB_CONFIRM=yes to proceed.");
    return;
  }

  const supabaseUrl = requireEnv("SUPABASE_URL");
  const serviceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const startedAt = Date.now();
  let broadcastId = "";
  const claimLatencies: number[] = [];
  const updateLatencies: number[] = [];
  let totalProcessed = 0;

  try {
    broadcastId = await createBroadcast(db);
    await seedSends(db, broadcastId, config.totalSends);

    const workers = Array.from({ length: config.workers }, () =>
      workerLoop(db, broadcastId, config.claimLimit, claimLatencies, updateLatencies)
    );
    const counts = await Promise.all(workers);
    totalProcessed = counts.reduce((sum, count) => sum + count, 0);
  } finally {
    if (broadcastId) {
      await cleanup(db, broadcastId);
    }
  }

  const durationMs = Date.now() - startedAt;
  const throughput = durationMs > 0 ? (totalProcessed / durationMs) * 1000 : 0;

  console.log("DB Load Profile Results");
  console.log("-----------------------");
  console.log(`total_sends_target=${config.totalSends}`);
  console.log(`workers=${config.workers}`);
  console.log(`claim_limit=${config.claimLimit}`);
  console.log(`processed=${totalProcessed}`);
  console.log(`duration_ms=${durationMs}`);
  console.log(`throughput_rows_per_sec=${throughput.toFixed(2)}`);
  console.log(`claim_calls=${claimLatencies.length}`);
  console.log(`update_calls=${updateLatencies.length}`);
  console.log(`claim_ms_p50=${percentile(claimLatencies, 50).toFixed(2)}`);
  console.log(`claim_ms_p95=${percentile(claimLatencies, 95).toFixed(2)}`);
  console.log(`update_ms_p50=${percentile(updateLatencies, 50).toFixed(2)}`);
  console.log(`update_ms_p95=${percentile(updateLatencies, 95).toFixed(2)}`);
}

await main();


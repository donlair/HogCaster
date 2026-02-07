import type { SupabaseClient } from "@supabase/supabase-js";
import { createDbClient } from "@/lib/db";
import { inngest } from "@/inngest/client";
import { createPostHogClient, type PostHogClient, type PostHogMember } from "@/modules/posthog-client";
import { createSecretProvider, type SecretProvider } from "@/modules/secrets";
import { createSubscriptionManager, type SubscriptionManager } from "@/modules/subscription-manager";

interface BroadcastRow {
  id: string;
  cohort_id: string;
  status: "draft" | "sending" | "sent" | "failed" | "paused";
}

interface RunRow {
  id: string;
  run_key: string;
  status: "running" | "completed" | "failed";
  processed_count: number;
  enqueued_count: number;
}

interface Candidate {
  email: string;
  posthogDistinctId: string | null;
}

export interface SendBroadcastDeps {
  db: SupabaseClient;
  posthogClient: PostHogClient;
  subscriptionManager: SubscriptionManager;
  enqueueBatchEvent: (params: { broadcastId: string; batchIndex: number; runKey: string }) => Promise<void>;
}

export interface OrchestrateOptions {
  broadcastId: string;
  runKey?: string;
  chunkSize?: number;
  batchSize?: number;
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function asCandidate(member: PostHogMember): Candidate | null {
  const rawEmail =
    typeof member.email === "string"
      ? member.email
      : typeof member.properties?.email === "string"
        ? (member.properties.email as string)
        : null;

  if (!rawEmail) {
    return null;
  }

  const email = normalizeEmail(rawEmail);
  if (!email.includes("@")) {
    return null;
  }

  const posthogDistinctId =
    typeof member.distinct_id === "string" && member.distinct_id.length > 0
      ? member.distinct_id
      : null;

  return { email, posthogDistinctId };
}

async function getBroadcast(db: SupabaseClient, broadcastId: string): Promise<BroadcastRow> {
  const result = await db
    .from("broadcasts")
    .select("id,cohort_id,status")
    .eq("id", broadcastId)
    .single();

  if (result.error || !result.data) {
    throw new Error("Broadcast not found");
  }

  return result.data as BroadcastRow;
}

async function getOrCreateRun(
  db: SupabaseClient,
  broadcastId: string,
  runKey: string
): Promise<RunRow> {
  const existing = await db
    .from("broadcast_runs")
    .select("id,run_key,status,processed_count,enqueued_count")
    .eq("broadcast_id", broadcastId)
    .eq("run_key", runKey)
    .maybeSingle();

  if (existing.error) {
    throw new Error(`Failed to load broadcast run: ${existing.error.message}`);
  }

  if (existing.data) {
    return existing.data as RunRow;
  }

  const inserted = await db
    .from("broadcast_runs")
    .insert({
      broadcast_id: broadcastId,
      run_key: runKey,
      status: "running",
      processed_count: 0,
      enqueued_count: 0
    })
    .select("id,run_key,status,processed_count,enqueued_count")
    .single();

  if (inserted.error || !inserted.data) {
    throw new Error(`Failed to create broadcast run: ${inserted.error?.message ?? "unknown"}`);
  }

  return inserted.data as RunRow;
}

async function markRun(
  db: SupabaseClient,
  runId: string,
  patch: Record<string, unknown>
): Promise<void> {
  const result = await db.from("broadcast_runs").update(patch).eq("id", runId);
  if (result.error) {
    throw new Error(`Failed to update broadcast run: ${result.error.message}`);
  }
}

async function processCandidateChunk(
  deps: SendBroadcastDeps,
  run: RunRow,
  broadcastId: string,
  state: { processed: number; enqueued: number; batchIndex: number },
  candidates: Candidate[],
  batchSize: number
): Promise<void> {
  if (candidates.length === 0) {
    return;
  }

  const dedupedMap = new Map<string, Candidate>();
  for (const candidate of candidates) {
    dedupedMap.set(candidate.email, candidate);
  }
  const deduped = [...dedupedMap.values()];

  const subscribed = await deps.subscriptionManager.filterSubscribed(deduped.map((item) => item.email));
  if (!subscribed.ok) {
    throw new Error(`Failed to filter subscriptions: ${subscribed.error.message}`);
  }

  const allowed = new Set(subscribed.value.map(normalizeEmail));
  const recipients = deduped.filter((item) => allowed.has(item.email));

  if (recipients.length > 0) {
    const rows = recipients.map((recipient) => ({
      broadcast_id: broadcastId,
      recipient_email: recipient.email,
      posthog_distinct_id: recipient.posthogDistinctId,
      status: "pending",
      idempotency_key: `${broadcastId}:${recipient.email}`
    }));

    const upsert = await deps.db
      .from("broadcast_sends")
      .upsert(rows, { onConflict: "broadcast_id,recipient_email" });
    if (upsert.error) {
      throw new Error(`Failed to enqueue broadcast sends: ${upsert.error.message}`);
    }
  }

  const batches = Math.ceil(recipients.length / batchSize);
  for (let i = 0; i < batches; i += 1) {
    state.batchIndex += 1;
    await deps.enqueueBatchEvent({
      broadcastId,
      batchIndex: state.batchIndex,
      runKey: run.run_key
    });
  }

  state.processed += candidates.length;
  state.enqueued += recipients.length;

  await markRun(deps.db, run.id, {
    status: "running",
    cursor: String(state.processed),
    processed_count: state.processed,
    enqueued_count: state.enqueued
  });
}

export async function orchestrateBroadcastSend(
  deps: SendBroadcastDeps,
  options: OrchestrateOptions
): Promise<{ ok: true; broadcastId: string; runId: string; processed: number; enqueued: number }> {
  const chunkSize = Math.max(1, options.chunkSize ?? 5000);
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 100, 100));
  const runKey = options.runKey ?? "default";

  const broadcast = await getBroadcast(deps.db, options.broadcastId);
  if (broadcast.status !== "sending") {
    throw new Error(`Broadcast is not sending (status=${broadcast.status})`);
  }

  const run = await getOrCreateRun(deps.db, options.broadcastId, runKey);
  if (run.status === "completed") {
    return {
      ok: true,
      broadcastId: options.broadcastId,
      runId: run.id,
      processed: run.processed_count,
      enqueued: run.enqueued_count
    };
  }

  const state = {
    processed: run.processed_count ?? 0,
    enqueued: run.enqueued_count ?? 0,
    batchIndex: 0
  };

  const chunk: Candidate[] = [];

  try {
    for await (const memberResult of deps.posthogClient.getAllCohortMembers(broadcast.cohort_id)) {
      if (!memberResult.ok) {
        throw new Error(`Failed to stream cohort members: ${memberResult.error.message}`);
      }

      const candidate = asCandidate(memberResult.value);
      if (candidate) {
        chunk.push(candidate);
      }

      if (chunk.length >= chunkSize) {
        await processCandidateChunk(deps, run, options.broadcastId, state, chunk.splice(0, chunk.length), batchSize);
      }
    }

    if (chunk.length > 0) {
      await processCandidateChunk(deps, run, options.broadcastId, state, chunk.splice(0, chunk.length), batchSize);
    }

    await markRun(deps.db, run.id, {
      status: "completed",
      completed_at: new Date().toISOString(),
      cursor: String(state.processed),
      processed_count: state.processed,
      enqueued_count: state.enqueued
    });

    return {
      ok: true,
      broadcastId: options.broadcastId,
      runId: run.id,
      processed: state.processed,
      enqueued: state.enqueued
    };
  } catch (error) {
    await markRun(deps.db, run.id, {
      status: "failed",
      failed_at: new Date().toISOString(),
      error: String(error),
      cursor: String(state.processed),
      processed_count: state.processed,
      enqueued_count: state.enqueued
    });
    throw error;
  }
}

async function loadPostHogClient(db: SupabaseClient, secretProvider: SecretProvider): Promise<PostHogClient> {
  const connectionResult = await db
    .from("posthog_connections")
    .select("instance_url,project_id,api_key_secret_id,project_api_key_secret_id")
    .eq("singleton", true)
    .maybeSingle();

  if (connectionResult.error || !connectionResult.data) {
    throw new Error("PostHog connection missing");
  }

  const connection = connectionResult.data as {
    instance_url: string;
    project_id: string;
    api_key_secret_id: string;
    project_api_key_secret_id: string;
  };

  const [apiKey, projectApiKey] = await Promise.all([
    secretProvider.readSecret(connection.api_key_secret_id),
    secretProvider.readSecret(connection.project_api_key_secret_id)
  ]);
  if (!apiKey.ok || !projectApiKey.ok) {
    throw new Error("Failed to read PostHog secret");
  }

  return createPostHogClient({
    instanceUrl: connection.instance_url,
    projectId: connection.project_id,
    apiKey: apiKey.value,
    projectApiKey: projectApiKey.value
  });
}

function getSecretProvider(db: SupabaseClient): SecretProvider {
  const preferred =
    process.env.SECRET_PROVIDER === "encrypted_db" ? "encrypted_db" : "supabase_vault";
  return createSecretProvider(db, {
    preferred,
    encryptionKeyBase64: process.env.SECRET_ENCRYPTION_KEY
  });
}

export const sendBroadcastFunction = inngest.createFunction(
  {
    id: "send-broadcast",
    idempotency: "event.data.broadcastId",
    concurrency: {
      limit: 1,
      key: "event.data.broadcastId"
    }
  },
  { event: "broadcast/send" },
  async ({ event }) => {
    const db = createDbClient();
    const secretProvider = getSecretProvider(db);
    const posthogClient = await loadPostHogClient(db, secretProvider);
    const subscriptionManager = createSubscriptionManager(db);

    return orchestrateBroadcastSend(
      {
        db,
        posthogClient,
        subscriptionManager,
        enqueueBatchEvent: async ({ broadcastId, batchIndex, runKey }) => {
          await inngest.send({
            name: "broadcast/send-batch",
            data: { broadcastId, batchIndex, runKey }
          });
        }
      },
      { broadcastId: event.data.broadcastId }
    );
  }
);

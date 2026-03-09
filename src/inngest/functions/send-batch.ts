import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError, RetryAfterError } from "inngest";
import { getEnv } from "../../lib/config";
import { createDbClient } from "../../lib/db";
import { F, T } from "../../lib/db-schema";
import { inngest } from "../client";
import { renderEmail } from "../../modules/email-renderer";
import { createPostHogClient, type PostHogClient } from "../../modules/posthog-client";
import { createResendClient } from "../../modules/resend-client";
import { createSecretProvider, type SecretProvider } from "../../modules/secrets";
import type { ModuleError } from "../../lib/result";

interface BroadcastRow {
  id: string;
  subject: string;
  body_markdown: string | null;
  body_html: string | null;
  from_email: string;
  from_name: string | null;
  reply_to: string | null;
  status: "draft" | "sending" | "sent" | "failed" | "paused";
}

interface SendRow {
  id: string;
  recipient_email: string;
  posthog_distinct_id: string | null;
}

interface ResendConnectionRow {
  api_key_secret_id: string;
  from_email: string;
  from_name: string | null;
}

interface PostHogConnectionRow {
  instance_url: string;
  project_id: string;
  api_key_secret_id: string;
  project_api_key_secret_id: string;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function getSendBatchFlowControl() {
  const env = getEnv();
  return {
    concurrencyLimit: parsePositiveInt(String(env.INNGEST_SEND_BATCH_CONCURRENCY), 10),
    throttleLimit: parsePositiveInt(String(env.INNGEST_SEND_BATCH_THROTTLE_LIMIT), 5),
    throttlePeriod: env.INNGEST_SEND_BATCH_THROTTLE_PERIOD as `${number}s`
  };
}

export interface SendBatchDeps {
  db: SupabaseClient;
  appUrl: string;
  loadResendConnection: () => Promise<{ apiKey: string; fromEmail: string; fromName: string | null }>;
  posthogClient?: PostHogClient;
}

export interface SendBatchOptions {
  broadcastId: string;
  batchIndex?: number;
  runKey?: string;
  claimLimit?: number;
}

function buildBatchIdempotencyKey(options: SendBatchOptions): string {
  const batchIndex = options.batchIndex ?? 0;
  const runKey = options.runKey ?? "default";
  return `${options.broadcastId}:run:${runKey}:batch:${batchIndex}`;
}

async function getBroadcast(db: SupabaseClient, broadcastId: string): Promise<BroadcastRow> {
  const result = await db
    .from(T.BROADCASTS)
    .select("id,subject,body_markdown,body_html,from_email,from_name,reply_to,status")
    .eq("id", broadcastId)
    .single();

  if (result.error || !result.data) {
    throw new NonRetriableError("Broadcast not found");
  }

  return result.data as BroadcastRow;
}

async function claimPending(
  db: SupabaseClient,
  broadcastId: string,
  claimLimit: number
): Promise<SendRow[]> {
  const claimResult = await db.rpc(F.CLAIM_PENDING_BROADCAST_SENDS, {
    p_broadcast_id: broadcastId,
    p_limit: claimLimit
  });

  if (claimResult.error) {
    throw new Error(`Failed to claim sends: ${claimResult.error.message}`);
  }

  return (claimResult.data ?? []) as SendRow[];
}

async function getCount(
  db: SupabaseClient,
  broadcastId: string,
  status: "pending" | "processing"
): Promise<number> {
  const result = await db
    .from(T.BROADCAST_SENDS)
    .select("id", { count: "exact", head: true })
    .eq("broadcast_id", broadcastId)
    .eq("status", status);

  if (result.error) {
    throw new Error(`Failed counting ${status} sends: ${result.error.message}`);
  }

  return result.count ?? 0;
}

async function finalizeBroadcastIfDone(db: SupabaseClient, broadcastId: string): Promise<void> {
  const [pending, processing] = await Promise.all([
    getCount(db, broadcastId, "pending"),
    getCount(db, broadcastId, "processing")
  ]);

  if (pending === 0 && processing === 0) {
    const result = await db
      .from(T.BROADCASTS)
      .update({
        status: "sent",
        completed_at: new Date().toISOString(),
        sent_at: new Date().toISOString()
      })
      .eq("id", broadcastId)
      .eq("status", "sending");
    if (result.error) {
      throw new Error(`Failed to finalize broadcast: ${result.error.message}`);
    }
  }
}

async function updateClaimedRows(
  db: SupabaseClient,
  claimed: SendRow[],
  patch: Record<string, unknown>
): Promise<void> {
  const result = await db
    .from(T.BROADCAST_SENDS)
    .update(patch)
    .in(
      "id",
      claimed.map((row) => row.id)
    );

  if (result.error) {
    throw new Error(`Failed to update claimed sends: ${result.error.message}`);
  }
}

function isRetryableResendError(error: ModuleError): boolean {
  if (error.code === "RATE_LIMITED" || error.code === "NETWORK_ERROR") {
    return true;
  }

  if (error.code === "CONCURRENT_IDEMPOTENT_REQUEST") {
    return true;
  }

  if (error.code === "RESEND_HTTP_ERROR") {
    const status = typeof error.context?.status === "number" ? error.context.status : null;
    return status !== null && status >= 500;
  }

  return false;
}

function renderSendInput(
  broadcast: BroadcastRow,
  send: SendRow,
  appUrl: string
): {
  to: string;
  subject: string;
  html: string;
  headers: Record<string, string>;
  tags: Array<{ name: string; value: string }>;
} {
  const unsubscribeUrl = `${appUrl.replace(/\/$/, "")}/unsubscribe/${send.id}`;
  const rendered = renderEmail(
    {
      subject: broadcast.subject,
      bodyMarkdown: broadcast.body_markdown ?? "",
      bodyHtml: broadcast.body_html ?? undefined
    },
    {
      email: send.recipient_email,
      unsubscribeUrl,
      variables: { email: send.recipient_email }
    }
  );

  return {
    to: send.recipient_email,
    subject: rendered.subject,
    html: rendered.html,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
    },
    tags: [
      { name: "broadcast_id", value: broadcast.id },
      ...(send.posthog_distinct_id ? [{ name: "distinct_id", value: send.posthog_distinct_id }] : [])
    ]
  };
}

export async function handleSendBatchFailure(
  db: SupabaseClient,
  broadcastId: string,
  errorMessage: string
): Promise<void> {
  const result = await db
    .from(T.BROADCAST_SENDS)
    .update({
      status: "failed",
      failed_at: new Date().toISOString(),
      error: errorMessage
    })
    .eq("broadcast_id", broadcastId)
    .eq("status", "processing");

  if (result.error) {
    throw new Error(`Failed to mark processing sends as failed: ${result.error.message}`);
  }

  await finalizeBroadcastIfDone(db, broadcastId);
}

export async function processBroadcastBatch(
  deps: SendBatchDeps,
  options: SendBatchOptions
): Promise<{ ok: true; broadcastId: string; claimed: number; sent: number }> {
  const claimLimit = Math.max(1, Math.min(options.claimLimit ?? 100, 100));
  const broadcast = await getBroadcast(deps.db, options.broadcastId);
  if (broadcast.status !== "sending") {
    return { ok: true, broadcastId: options.broadcastId, claimed: 0, sent: 0 };
  }

  const claimed = await claimPending(deps.db, options.broadcastId, claimLimit);
  if (claimed.length === 0) {
    await finalizeBroadcastIfDone(deps.db, options.broadcastId);
    return { ok: true, broadcastId: options.broadcastId, claimed: 0, sent: 0 };
  }

  const resendConnection = await deps.loadResendConnection();
  const resendClient = createResendClient({ apiKey: resendConnection.apiKey });
  const fromEmail = broadcast.from_email || resendConnection.fromEmail;
  const fromName = broadcast.from_name ?? resendConnection.fromName;
  const from = fromName ? `${fromName} <${fromEmail}>` : fromEmail;

  const emails = claimed.map((send) => {
    const rendered = renderSendInput(broadcast, send, deps.appUrl);
    const headers: Record<string, string> = { ...rendered.headers };
    if (broadcast.reply_to) {
      headers["Reply-To"] = broadcast.reply_to;
    }

    return {
      from,
      to: rendered.to,
      subject: rendered.subject,
      html: rendered.html,
      headers,
      tags: rendered.tags
    };
  });

  const sendResult = await resendClient.sendBatch({
    emails,
    idempotencyKey: buildBatchIdempotencyKey(options)
  });

  if (!sendResult.ok) {
    const errorCode = sendResult.error.code;

    if (errorCode === "RATE_LIMITED") {
      await updateClaimedRows(deps.db, claimed, {
        status: "pending",
        claimed_at: null,
        error: sendResult.error.message
      });
      const retryAfterSec = typeof sendResult.error.context?.retryAfter === "number"
        ? sendResult.error.context.retryAfter
        : 60;
      throw new RetryAfterError(
        `Rate limited by Resend: ${sendResult.error.message}`,
        `${retryAfterSec}s`
      );
    }

    if (errorCode === "IDEMPOTENCY_KEY_INVALID" || errorCode === "IDEMPOTENT_REQUEST_MISMATCH") {
      await updateClaimedRows(deps.db, claimed, {
        status: "failed",
        failed_at: new Date().toISOString(),
        error: sendResult.error.message
      });
      await finalizeBroadcastIfDone(deps.db, options.broadcastId);
      throw new NonRetriableError(`Resend idempotency error: ${sendResult.error.message}`);
    }

    if (isRetryableResendError(sendResult.error)) {
      await updateClaimedRows(deps.db, claimed, {
        status: "pending",
        claimed_at: null,
        error: sendResult.error.message
      });
      throw new Error(`Resend batch transient failure: ${sendResult.error.message}`);
    }

    await updateClaimedRows(deps.db, claimed, {
      status: "failed",
      failed_at: new Date().toISOString(),
      error: sendResult.error.message
    });
    await finalizeBroadcastIfDone(deps.db, options.broadcastId);
    return { ok: true, broadcastId: options.broadcastId, claimed: claimed.length, sent: 0 };
  }

  const now = new Date().toISOString();
  const ids = sendResult.value.data;
  const sendUpdates = claimed.map((send, i) => ({
    id: send.id,
    resend_email_id: ids[i]?.id ?? null
  }));
  const rpcResult = await deps.db.rpc(F.UPDATE_SENT_BROADCAST_SENDS, {
    p_sends: sendUpdates,
    p_sent_at: now
  });
  if (rpcResult.error) {
    throw new Error(`Failed to update send statuses: ${rpcResult.error.message}`);
  }

  const captureEvents = claimed
    .map((send, i) => {
      if (!send.posthog_distinct_id) {
        return null;
      }

      return {
        event: "email_sent",
        distinctId: send.posthog_distinct_id,
        properties: {
          email_id: ids[i]?.id ?? "",
          broadcast_id: options.broadcastId,
          email: send.recipient_email,
          subject: broadcast.subject,
          $lib: "hogcaster",
          $set: { last_email_sent_at: now },
          $set_once: { first_email_sent_at: now }
        },
        timestamp: now
      };
    })
    .filter((event): event is NonNullable<typeof event> => event !== null);

  if (captureEvents.length > 0 && deps.posthogClient) {
    const captureResult = await deps.posthogClient.captureBatch({ events: captureEvents });
    if (!captureResult.ok) {
      console.warn("PostHog captureBatch failed for send-batch", {
        broadcastId: options.broadcastId,
        batchIndex: options.batchIndex ?? 0,
        eventCount: captureEvents.length,
        error: captureResult.error
      });
    }
  }

  await finalizeBroadcastIfDone(deps.db, options.broadcastId);
  return { ok: true, broadcastId: options.broadcastId, claimed: claimed.length, sent: claimed.length };
}

async function loadResendConnection(
  db: SupabaseClient,
  secretProvider: SecretProvider
): Promise<{ apiKey: string; fromEmail: string; fromName: string | null }> {
  const result = await db
    .from(T.RESEND_CONNECTIONS)
    .select("api_key_secret_id,from_email,from_name")
    .eq("singleton", true)
    .maybeSingle();

  if (result.error || !result.data) {
    throw new Error("Resend connection missing");
  }

  const row = result.data as ResendConnectionRow;
  const secret = await secretProvider.readSecret(row.api_key_secret_id);
  if (!secret.ok) {
    throw new Error("Failed to read Resend API key");
  }

  return { apiKey: secret.value, fromEmail: row.from_email, fromName: row.from_name };
}

export async function loadPostHogClient(
  db: SupabaseClient,
  secretProvider: SecretProvider
): Promise<PostHogClient | undefined> {
  try {
    const connectionResult = await db
      .from(T.POSTHOG_CONNECTIONS)
      .select("instance_url,project_id,api_key_secret_id,project_api_key_secret_id")
      .eq("singleton", true)
      .maybeSingle();

    if (connectionResult.error) {
      console.warn("PostHog disabled for send-batch", {
        source: "loadPostHogClient",
        reason: "connection_query_failed",
        error: connectionResult.error.message
      });
      return undefined;
    }

    if (!connectionResult.data) {
      console.warn("PostHog disabled for send-batch", {
        source: "loadPostHogClient",
        reason: "connection_missing"
      });
      return undefined;
    }

    const row = connectionResult.data as PostHogConnectionRow;
    if (
      !row.instance_url ||
      !row.project_id ||
      !row.api_key_secret_id ||
      !row.project_api_key_secret_id
    ) {
      console.warn("PostHog disabled for send-batch", {
        source: "loadPostHogClient",
        reason: "connection_invalid"
      });
      return undefined;
    }

    const [apiKey, projectApiKey] = await Promise.all([
      secretProvider.readSecret(row.api_key_secret_id),
      secretProvider.readSecret(row.project_api_key_secret_id)
    ]);

    if (!apiKey.ok || !projectApiKey.ok) {
      console.warn("PostHog disabled for send-batch", {
        source: "loadPostHogClient",
        reason: "secret_read_failed",
        apiKeyError: !apiKey.ok ? apiKey.error.code : undefined,
        projectApiKeyError: !projectApiKey.ok ? projectApiKey.error.code : undefined
      });
      return undefined;
    }

    return createPostHogClient({
      instanceUrl: row.instance_url,
      projectId: row.project_id,
      apiKey: apiKey.value,
      projectApiKey: projectApiKey.value
    });
  } catch (error) {
    console.warn("PostHog disabled for send-batch", {
      source: "loadPostHogClient",
      reason: "unexpected_error",
      error: String(error)
    });
    return undefined;
  }
}

function getSecretProvider(db: SupabaseClient): SecretProvider {
  const env = getEnv();
  return createSecretProvider(db, {
    preferred: env.SECRET_PROVIDER,
    encryptionKeyBase64: env.SECRET_ENCRYPTION_KEY
  });
}

export const sendBatchFunction = inngest.createFunction(
  (() => {
    const flow = getSendBatchFlowControl();
    return {
      id: "send-batch",
      retries: 3,
      concurrency: {
        limit: flow.concurrencyLimit,
        key: "event.data.broadcastId"
      },
      throttle: {
        limit: flow.throttleLimit,
        period: flow.throttlePeriod,
        key: "event.data.broadcastId"
      },
      onFailure: async ({ event }: { event: { data: { event: { data: { broadcastId: string } }; error: { message: string } } } }) => {
        const broadcastId = event.data.event.data.broadcastId;
        const errorMessage = event.data.error.message;
        const db = createDbClient();
        await handleSendBatchFailure(db, broadcastId, errorMessage);
      }
    };
  })(),
  { event: "broadcast/send-batch" },
  async ({ event }) => {
    const env = getEnv();
    const db = createDbClient();
    const secretProvider = getSecretProvider(db);
    const appUrl = env.APP_URL;
    if (!appUrl) {
      throw new NonRetriableError("APP_URL environment variable is required — unsubscribe links cannot be generated without it");
    }

    return processBroadcastBatch(
      {
        db,
        appUrl,
        loadResendConnection: () => loadResendConnection(db, secretProvider),
        posthogClient: await loadPostHogClient(db, secretProvider)
      },
      {
        broadcastId: event.data.broadcastId,
        batchIndex: event.data.batchIndex,
        runKey: event.data.runKey
      }
    );
  }
);

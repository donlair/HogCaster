import { http, HttpResponse } from "msw";
import { NonRetriableError, RetryAfterError } from "inngest";
import { F, T } from "../../src/lib/db-schema";
import { server } from "../mocks/server";
import { orchestrateBroadcastSend, type SendBroadcastDeps } from "../../src/inngest/functions/send-broadcast";
import { processBroadcastBatch, handleSendBatchFailure, type SendBatchDeps } from "../../src/inngest/functions/send-batch";
import type { PostHogMember } from "../../src/modules/posthog-client/types";

// ---------------------------------------------------------------------------
// Shared mock store
// ---------------------------------------------------------------------------

interface BroadcastRow {
  id: string;
  cohort_id: string;
  subject: string;
  body_markdown: string | null;
  body_html: string | null;
  from_email: string;
  from_name: string | null;
  reply_to: string | null;
  status: string;
  completed_at?: string | null;
  sent_at?: string | null;
}

interface BroadcastRunRow {
  id: string;
  broadcast_id: string;
  run_key: string;
  status: string;
  processed_count: number;
  enqueued_count: number;
  cursor?: string;
  completed_at?: string | null;
  failed_at?: string | null;
  error?: string | null;
}

interface BroadcastSendRow {
  id: string;
  broadcast_id: string;
  recipient_email: string;
  posthog_distinct_id: string | null;
  status: string;
  idempotency_key: string;
  resend_email_id?: string | null;
  claimed_at?: string | null;
  sent_at?: string | null;
  error?: string | null;
}

interface MockStore {
  broadcasts: BroadcastRow[];
  broadcast_runs: BroadcastRunRow[];
  broadcast_sends: BroadcastSendRow[];
  nextId: number;
}

function createMockStore(broadcast: Partial<BroadcastRow> & { id: string }): MockStore {
  return {
    broadcasts: [
      {
        id: broadcast.id,
        cohort_id: broadcast.cohort_id ?? "cohort-1",
        subject: broadcast.subject ?? "Hello",
        body_markdown: broadcast.body_markdown ?? "Hi {{email}}",
        body_html: broadcast.body_html ?? null,
        from_email: broadcast.from_email ?? "team@example.com",
        from_name: broadcast.from_name ?? "Team",
        reply_to: broadcast.reply_to ?? null,
        status: broadcast.status ?? "sending",
      },
    ],
    broadcast_runs: [],
    broadcast_sends: [],
    nextId: 1,
  };
}

function createMockSupabaseClient(store: MockStore) {
  function genId(): string {
    return `mock-${store.nextId++}`;
  }

  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === F.CLAIM_PENDING_BROADCAST_SENDS) {
        const broadcastId = args.p_broadcast_id as string;
        const limit = args.p_limit as number;
        const pending = store.broadcast_sends.filter(
          (s) => s.broadcast_id === broadcastId && s.status === "pending"
        );
        const claimed = pending.slice(0, limit);
        for (const row of claimed) {
          row.status = "processing";
          row.claimed_at = new Date().toISOString();
        }
        return {
          data: claimed.map((r) => ({
            id: r.id,
            recipient_email: r.recipient_email,
            posthog_distinct_id: r.posthog_distinct_id,
          })),
          error: null,
        };
      }

      if (name === F.UPDATE_SENT_BROADCAST_SENDS) {
        const sends = args.p_sends as Array<{ id: string; resend_email_id: string | null }>;
        const sentAt = args.p_sent_at as string;
        for (const update of sends) {
          const row = store.broadcast_sends.find((s) => s.id === update.id);
          if (row) {
            row.status = "sent";
            row.resend_email_id = update.resend_email_id;
            row.sent_at = sentAt;
          }
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    },

    from: (table: string) => {
      if (table === T.BROADCASTS) {
        return {
          select: (_cols?: string) => ({
            eq: (_col: string, val: string) => ({
              single: async () => {
                const row = store.broadcasts.find((b) => b.id === val);
                return row ? { data: { ...row }, error: null } : { data: null, error: { message: "Not found" } };
              },
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: (col1: string, val1: string) => ({
              eq: async (col2: string, val2: string) => {
                const row = store.broadcasts.find(
                  (b) => (b as unknown as Record<string, unknown>)[col1] === val1 && (b as unknown as Record<string, unknown>)[col2] === val2
                );
                if (row) {
                  Object.assign(row, patch);
                }
                return { error: null };
              },
            }),
          }),
        };
      }

      if (table === T.BROADCAST_RUNS) {
        return {
          select: (_cols?: string) => ({
            eq: (_col1: string, val1: string) => ({
              eq: (_col2: string, val2: string) => ({
                maybeSingle: async () => {
                  const row = store.broadcast_runs.find(
                    (r) => r.broadcast_id === val1 && r.run_key === val2
                  );
                  return { data: row ? { ...row } : null, error: null };
                },
              }),
            }),
          }),
          insert: (data: Record<string, unknown>) => ({
            select: (_cols?: string) => ({
              single: async () => {
                const row: BroadcastRunRow = {
                  id: genId(),
                  broadcast_id: data.broadcast_id as string,
                  run_key: data.run_key as string,
                  status: data.status as string,
                  processed_count: (data.processed_count as number) ?? 0,
                  enqueued_count: (data.enqueued_count as number) ?? 0,
                };
                store.broadcast_runs.push(row);
                return { data: { ...row }, error: null };
              },
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: (_col: string, val: string) => {
              const row = store.broadcast_runs.find((r) => r.id === val);
              if (row) {
                Object.assign(row, patch);
              }
              return { error: null };
            },
          }),
        };
      }

      if (table === T.BROADCAST_SENDS) {
        return {
          upsert: async (rows: Array<Record<string, unknown>>, _opts?: unknown) => {
            for (const incoming of rows) {
              const existing = store.broadcast_sends.find(
                (s) =>
                  s.broadcast_id === incoming.broadcast_id &&
                  s.recipient_email === incoming.recipient_email
              );
              if (existing) {
                Object.assign(existing, incoming);
              } else {
                store.broadcast_sends.push({
                  id: genId(),
                  broadcast_id: incoming.broadcast_id as string,
                  recipient_email: incoming.recipient_email as string,
                  posthog_distinct_id: (incoming.posthog_distinct_id as string | null) ?? null,
                  status: (incoming.status as string) ?? "pending",
                  idempotency_key: (incoming.idempotency_key as string) ?? "",
                });
              }
            }
            return { error: null };
          },
          select: (_cols: string, opts?: { count?: string; head?: boolean }) => ({
            eq: (_col1: string, val1: string) => ({
              eq: (_col2: string, val2: string) => {
                if (opts?.count === "exact") {
                  const count = store.broadcast_sends.filter(
                    (s) => s.broadcast_id === val1 && s.status === val2
                  ).length;
                  return { count, error: null } as { count: number; error: null };
                }
                return { data: [], error: null };
              },
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            in: (_col: string, ids: string[]) => {
              for (const id of ids) {
                const row = store.broadcast_sends.find((s) => s.id === id);
                if (row) {
                  Object.assign(row, patch);
                }
              }
              return { error: null };
            },
            eq: (_col1: string, _val1: string) => ({
              eq: async (_col2: string, _val2: string) => {
                const matches = store.broadcast_sends.filter(
                  (s) =>
                    (s as unknown as Record<string, unknown>)[_col1] === _val1 &&
                    (s as unknown as Record<string, unknown>)[_col2] === _val2
                );
                for (const row of matches) {
                  Object.assign(row, patch);
                }
                return { error: null };
              },
            }),
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return client;
}

// ---------------------------------------------------------------------------
// Mock PostHog client factory
// ---------------------------------------------------------------------------

function createMockPostHogClient(members: PostHogMember[]) {
  return {
    async *getAllCohortMembers(_cohortId: string) {
      for (const member of members) {
        yield { ok: true as const, value: member };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Mock subscription manager factory
// ---------------------------------------------------------------------------

function createMockSubscriptionManager(subscribedEmails: string[] | null = null) {
  return {
    filterSubscribed: async (emails: string[]) => {
      if (subscribedEmails === null) {
        return { ok: true as const, value: emails };
      }
      const subscribed = new Set(subscribedEmails.map((e) => e.toLowerCase()));
      return {
        ok: true as const,
        value: emails.filter((e) => subscribed.has(e.toLowerCase())),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// MSW helpers
// ---------------------------------------------------------------------------

interface ResendCallEntry {
  idempotencyKey: string | null;
  emails: Array<{ from: string; to: string; subject: string }>;
}

function setupResendHandler(): ResendCallEntry[] {
  const callLog: ResendCallEntry[] = [];
  let emailIdCounter = 0;

  server.use(
    http.post("https://api.resend.com/emails/batch", async ({ request }) => {
      const idempotencyKey = request.headers.get("Idempotency-Key");
      const emails = (await request.json()) as Array<{ from: string; to: string; subject: string }>;

      callLog.push({ idempotencyKey, emails });

      const data = emails.map(() => ({ id: `re_${++emailIdCounter}` }));
      return HttpResponse.json({ data });
    })
  );

  return callLog;
}

// ---------------------------------------------------------------------------
// Pipeline runner: orchestrator → worker
// ---------------------------------------------------------------------------

interface PipelineConfig {
  store: MockStore;
  members: PostHogMember[];
  subscribedEmails?: string[] | null;
  broadcastId: string;
  chunkSize?: number;
  batchSize?: number;
  driveWorkersOneAtATime?: boolean;
}

async function runPipeline(config: PipelineConfig) {
  const db = createMockSupabaseClient(config.store);
  const batchEvents: Array<{ broadcastId: string; batchIndex: number; runKey: string }> = [];

  const orchestratorResult = await orchestrateBroadcastSend(
    {
      db: db as never,
      posthogClient: createMockPostHogClient(config.members) as never,
      subscriptionManager: createMockSubscriptionManager(config.subscribedEmails ?? null) as never,
      enqueueBatchEvent: async (params: { broadcastId: string; batchIndex: number; runKey: string }) => {
        batchEvents.push(params);
      },
    } satisfies Record<string, unknown> as unknown as SendBroadcastDeps,
    {
      broadcastId: config.broadcastId,
      chunkSize: config.chunkSize,
      batchSize: config.batchSize,
    }
  );

  const workerResults: Array<{ claimed: number; sent: number }> = [];

  if (config.driveWorkersOneAtATime) {
    for (const event of batchEvents) {
      const workerDb = createMockSupabaseClient(config.store);
      const result = await processBroadcastBatch(
        {
          db: workerDb as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        } satisfies Record<string, unknown> as unknown as SendBatchDeps,
        {
          broadcastId: event.broadcastId,
          batchIndex: event.batchIndex,
          runKey: event.runKey,
        }
      );
      workerResults.push({ claimed: result.claimed, sent: result.sent });
    }
  } else {
    for (const event of batchEvents) {
      const workerDb = createMockSupabaseClient(config.store);
      const result = await processBroadcastBatch(
        {
          db: workerDb as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        } satisfies Record<string, unknown> as unknown as SendBatchDeps,
        {
          broadcastId: event.broadcastId,
          batchIndex: event.batchIndex,
          runKey: event.runKey,
        }
      );
      workerResults.push({ claimed: result.claimed, sent: result.sent });
    }
  }

  return { orchestratorResult, batchEvents, workerResults };
}

// ---------------------------------------------------------------------------
// Helper to make PostHogMember objects
// ---------------------------------------------------------------------------

function member(email: string, distinctId?: string): PostHogMember {
  return {
    uuid: crypto.randomUUID(),
    distinct_ids: [distinctId ?? email],
    properties: { email },
    created_at: new Date().toISOString(),
    is_identified: true,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("send-pipeline integration", () => {
  it("happy path end-to-end (5 members, chunkSize=3, batchSize=2)", async () => {
    const store = createMockStore({ id: "b1" });
    const resendCallLog = setupResendHandler();

    const { orchestratorResult, batchEvents, workerResults } = await runPipeline({
      store,
      members: [
        member("a@example.com"),
        member("b@example.com"),
        member("c@example.com"),
        member("d@example.com"),
        member("e@example.com"),
      ],
      broadcastId: "b1",
      chunkSize: 3,
      batchSize: 2,
    });

    // Orchestrator
    expect(orchestratorResult.processed).toBe(5);
    expect(orchestratorResult.enqueued).toBe(5);
    expect(batchEvents).toHaveLength(3); // ceil(3/2) + ceil(2/2) = 2 + 1

    // Sends inserted
    expect(store.broadcast_sends).toHaveLength(5);

    // Workers processed all
    const totalSent = workerResults.reduce((sum, r) => sum + r.sent, 0);
    expect(totalSent).toBe(5);

    // All sends are now "sent" with resend_email_id
    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("sent");
      expect(send.resend_email_id).toBeTruthy();
    }

    // Broadcast finalized
    expect(store.broadcasts[0]?.status).toBe("sent");
    expect(store.broadcasts[0]?.completed_at).toBeTruthy();

    // Run completed
    expect(store.broadcast_runs[0]?.status).toBe("completed");

    // Resend calls have correct idempotency key format
    for (const call of resendCallLog) {
      expect(call.idempotencyKey).toMatch(/^b1:run:default:batch:\d+$/);
    }
  });

  it("partial subscription filtering (6 members, 3 subscribed)", async () => {
    const store = createMockStore({ id: "b2" });
    setupResendHandler();

    const subscribedEmails = ["a@example.com", "c@example.com", "e@example.com"];

    const { orchestratorResult } = await runPipeline({
      store,
      members: [
        member("a@example.com"),
        member("b@example.com"),
        member("c@example.com"),
        member("d@example.com"),
        member("e@example.com"),
        member("f@example.com"),
      ],
      subscribedEmails,
      broadcastId: "b2",
      chunkSize: 10,
      batchSize: 5,
    });

    expect(orchestratorResult.processed).toBe(6);
    expect(orchestratorResult.enqueued).toBe(3);
    expect(store.broadcast_sends).toHaveLength(3);

    const recipientEmails = store.broadcast_sends.map((s) => s.recipient_email).sort();
    expect(recipientEmails).toEqual(["a@example.com", "c@example.com", "e@example.com"]);

    // All should be sent after workers run
    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("sent");
    }

    expect(store.broadcasts[0]?.status).toBe("sent");
  });

  it("finalization timing: broadcast stays sending after first worker, finalizes after last", async () => {
    const store = createMockStore({ id: "b3" });
    const resendCallLog = setupResendHandler();

    const db = createMockSupabaseClient(store);
    const batchEvents: Array<{ broadcastId: string; batchIndex: number; runKey: string }> = [];

    // Run orchestrator: 4 members, batchSize=2 → 2 batch events
    await orchestrateBroadcastSend(
      {
        db: db as never,
        posthogClient: createMockPostHogClient([
          member("a@example.com"),
          member("b@example.com"),
          member("c@example.com"),
          member("d@example.com"),
        ]) as never,
        subscriptionManager: createMockSubscriptionManager() as never,
        enqueueBatchEvent: async (params: { broadcastId: string; batchIndex: number; runKey: string }) => {
          batchEvents.push(params);
        },
      } satisfies Record<string, unknown> as unknown as SendBroadcastDeps,
      { broadcastId: "b3", chunkSize: 10, batchSize: 2 }
    );

    expect(batchEvents).toHaveLength(2);
    expect(store.broadcast_sends).toHaveLength(4);

    // Drive first worker — should claim first 2 sends (up to claimLimit)
    const workerDb1 = createMockSupabaseClient(store);
    await processBroadcastBatch(
      {
        db: workerDb1 as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team",
        }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b3", batchIndex: batchEvents[0]?.batchIndex, runKey: batchEvents[0]?.runKey, claimLimit: 2 }
    );

    // After first worker: 2 sent, 2 still pending → broadcast should still be "sending"
    const sentCount = store.broadcast_sends.filter((s) => s.status === "sent").length;
    const pendingCount = store.broadcast_sends.filter((s) => s.status === "pending").length;
    expect(sentCount).toBe(2);
    expect(pendingCount).toBe(2);
    expect(store.broadcasts[0]?.status).toBe("sending");

    // Drive second worker
    const workerDb2 = createMockSupabaseClient(store);
    await processBroadcastBatch(
      {
        db: workerDb2 as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team",
        }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b3", batchIndex: batchEvents[1]?.batchIndex, runKey: batchEvents[1]?.runKey, claimLimit: 2 }
    );

    // Now all 4 are sent → broadcast finalized
    expect(store.broadcast_sends.every((s) => s.status === "sent")).toBe(true);
    expect(store.broadcasts[0]?.status).toBe("sent");
    expect(resendCallLog).toHaveLength(2);
  });

  it("deduplication: duplicate emails produce only unique sends", async () => {
    const store = createMockStore({ id: "b4" });
    setupResendHandler();

    const { orchestratorResult } = await runPipeline({
      store,
      members: [
        member("a@example.com", "id-1"),
        member("b@example.com", "id-2"),
        member("a@example.com", "id-3"), // duplicate
        member("c@example.com", "id-4"),
        member("b@example.com", "id-5"), // duplicate
      ],
      broadcastId: "b4",
      chunkSize: 10,
      batchSize: 10,
    });

    // Orchestrator saw 5 members
    expect(orchestratorResult.processed).toBe(5);
    // Only 3 unique emails → 3 sends
    expect(orchestratorResult.enqueued).toBe(3);
    expect(store.broadcast_sends).toHaveLength(3);

    const recipientEmails = store.broadcast_sends.map((s) => s.recipient_email).sort();
    expect(recipientEmails).toEqual(["a@example.com", "b@example.com", "c@example.com"]);

    // All sent
    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("sent");
    }

    expect(store.broadcasts[0]?.status).toBe("sent");
  });

  it("empty cohort: zero sends, zero batch events, run completed", async () => {
    const store = createMockStore({ id: "b5" });

    const { orchestratorResult, batchEvents, workerResults } = await runPipeline({
      store,
      members: [],
      broadcastId: "b5",
      chunkSize: 10,
      batchSize: 10,
    });

    expect(orchestratorResult.processed).toBe(0);
    expect(orchestratorResult.enqueued).toBe(0);
    expect(batchEvents).toHaveLength(0);
    expect(workerResults).toHaveLength(0);
    expect(store.broadcast_sends).toHaveLength(0);
    expect(store.broadcast_runs[0]?.status).toBe("completed");
  });

  // -------------------------------------------------------------------------
  // Error-path and edge-case tests
  // -------------------------------------------------------------------------

  it("rate limit (429) reverts sends to pending", async () => {
    const store = createMockStore({ id: "b6" });

    // Seed two pending sends
    store.broadcast_sends.push(
      { id: "s1", broadcast_id: "b6", recipient_email: "a@example.com", posthog_distinct_id: null, status: "pending", idempotency_key: "b6:a@example.com" },
      { id: "s2", broadcast_id: "b6", recipient_email: "b@example.com", posthog_distinct_id: null, status: "pending", idempotency_key: "b6:b@example.com" },
    );

    // MSW: return 429 with retry-after header
    server.use(
      http.post("https://api.resend.com/emails/batch", () => {
        return new HttpResponse(
          JSON.stringify({ name: "rate_limit_exceeded", message: "Too many requests" }),
          { status: 429, headers: { "retry-after": "10", "content-type": "application/json" } },
        );
      }),
    );

    const db = createMockSupabaseClient(store);
    const err = await processBroadcastBatch(
      {
        db: db as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({ apiKey: "rk_test", fromEmail: "team@example.com", fromName: "Team" }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b6", batchIndex: 0, runKey: "default" },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RetryAfterError);

    // Sends reverted to pending
    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("pending");
      expect(send.claimed_at).toBeNull();
    }

    // Broadcast stays "sending" (not finalized)
    expect(store.broadcasts[0]?.status).toBe("sending");
  });

  it("non-retryable idempotency error marks sends failed", async () => {
    const store = createMockStore({ id: "b7" });

    store.broadcast_sends.push(
      { id: "s1", broadcast_id: "b7", recipient_email: "a@example.com", posthog_distinct_id: null, status: "pending", idempotency_key: "b7:a@example.com" },
      { id: "s2", broadcast_id: "b7", recipient_email: "b@example.com", posthog_distinct_id: null, status: "pending", idempotency_key: "b7:b@example.com" },
    );

    // MSW: return 422 with idempotency error
    server.use(
      http.post("https://api.resend.com/emails/batch", () => {
        return HttpResponse.json(
          { name: "invalid_idempotency_key", message: "Idempotency key already used" },
          { status: 422 },
        );
      }),
    );

    const db = createMockSupabaseClient(store);
    const err = await processBroadcastBatch(
      {
        db: db as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({ apiKey: "rk_test", fromEmail: "team@example.com", fromName: "Team" }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b7", batchIndex: 0, runKey: "default" },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NonRetriableError);

    // Sends marked failed
    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("failed");
    }

    // No pending/processing left → broadcast finalized
    expect(store.broadcasts[0]?.status).toBe("sent");
    expect(store.broadcasts[0]?.completed_at).toBeTruthy();
  });

  it("onFailure handler marks processing rows failed and finalizes", async () => {
    const store = createMockStore({ id: "b8" });

    // Pre-populate sends: 2 already sent, 2 stuck in processing
    store.broadcast_sends.push(
      { id: "s1", broadcast_id: "b8", recipient_email: "a@example.com", posthog_distinct_id: null, status: "sent", idempotency_key: "b8:a@example.com", resend_email_id: "re_1", sent_at: new Date().toISOString() },
      { id: "s2", broadcast_id: "b8", recipient_email: "b@example.com", posthog_distinct_id: null, status: "sent", idempotency_key: "b8:b@example.com", resend_email_id: "re_2", sent_at: new Date().toISOString() },
      { id: "s3", broadcast_id: "b8", recipient_email: "c@example.com", posthog_distinct_id: null, status: "processing", idempotency_key: "b8:c@example.com" },
      { id: "s4", broadcast_id: "b8", recipient_email: "d@example.com", posthog_distinct_id: null, status: "processing", idempotency_key: "b8:d@example.com" },
    );

    const db = createMockSupabaseClient(store);
    await handleSendBatchFailure(db as never, "b8", "Function exhausted retries");

    // Processing rows became failed
    expect(store.broadcast_sends.find((s) => s.id === "s3")?.status).toBe("failed");
    expect(store.broadcast_sends.find((s) => s.id === "s4")?.status).toBe("failed");
    // Already-sent rows untouched
    expect(store.broadcast_sends.find((s) => s.id === "s1")?.status).toBe("sent");
    expect(store.broadcast_sends.find((s) => s.id === "s2")?.status).toBe("sent");

    // No pending/processing left → broadcast finalized
    expect(store.broadcasts[0]?.status).toBe("sent");
    expect(store.broadcasts[0]?.completed_at).toBeTruthy();
  });

  it("members with missing/invalid emails are skipped", async () => {
    const store = createMockStore({ id: "b9" });
    setupResendHandler();

    const { orchestratorResult } = await runPipeline({
      store,
      members: [
        member("valid@example.com"),
        { uuid: "u1", distinct_ids: ["id-no-email"], properties: {}, created_at: "", is_identified: true },
        { uuid: "u2", distinct_ids: ["id-empty"], properties: { email: "" }, created_at: "", is_identified: true },
        { uuid: "u3", distinct_ids: ["id-bad"], properties: { email: "no-at-sign" }, created_at: "", is_identified: true },
        member("also-valid@example.com"),
      ],
      broadcastId: "b9",
      chunkSize: 10,
      batchSize: 10,
    });

    // Only valid-email members pass asCandidate and count toward processed
    expect(orchestratorResult.processed).toBe(2);
    expect(orchestratorResult.enqueued).toBe(2);
    expect(store.broadcast_sends).toHaveLength(2);

    const emails = store.broadcast_sends.map((s) => s.recipient_email).sort();
    expect(emails).toEqual(["also-valid@example.com", "valid@example.com"]);

    for (const send of store.broadcast_sends) {
      expect(send.status).toBe("sent");
    }
  });

  it("mixed success: partial Resend failure within a pipeline run", async () => {
    const store = createMockStore({ id: "b10" });

    let batchCallCount = 0;
    let emailIdCounter = 0;

    // First batch succeeds, second batch returns 500
    server.use(
      http.post("https://api.resend.com/emails/batch", async ({ request }) => {
        batchCallCount++;
        const emails = (await request.json()) as Array<{ from: string; to: string; subject: string }>;

        if (batchCallCount === 1) {
          const data = emails.map(() => ({ id: `re_${++emailIdCounter}` }));
          return HttpResponse.json({ data });
        }

        // Second call: transient 500
        return HttpResponse.json(
          { name: "internal_server_error", message: "Internal server error" },
          { status: 500 },
        );
      }),
    );

    const db = createMockSupabaseClient(store);
    const batchEvents: Array<{ broadcastId: string; batchIndex: number; runKey: string }> = [];

    // Orchestrator: 4 members, batchSize=2 → 2 batch events
    await orchestrateBroadcastSend(
      {
        db: db as never,
        posthogClient: createMockPostHogClient([
          member("a@example.com"),
          member("b@example.com"),
          member("c@example.com"),
          member("d@example.com"),
        ]) as never,
        subscriptionManager: createMockSubscriptionManager() as never,
        enqueueBatchEvent: async (params: { broadcastId: string; batchIndex: number; runKey: string }) => { batchEvents.push(params); },
      } satisfies Record<string, unknown> as unknown as SendBroadcastDeps,
      { broadcastId: "b10", chunkSize: 10, batchSize: 2 },
    );

    expect(batchEvents).toHaveLength(2);
    expect(store.broadcast_sends).toHaveLength(4);

    // First batch: succeeds
    const workerDb1 = createMockSupabaseClient(store);
    await processBroadcastBatch(
      {
        db: workerDb1 as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({ apiKey: "rk_test", fromEmail: "team@example.com", fromName: "Team" }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b10", batchIndex: batchEvents[0]?.batchIndex, runKey: batchEvents[0]?.runKey, claimLimit: 2 },
    );

    // Second batch: transient 500 → throws retryable error, sends revert to pending
    const workerDb2 = createMockSupabaseClient(store);
    const batchErr = await processBroadcastBatch(
      {
        db: workerDb2 as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({ apiKey: "rk_test", fromEmail: "team@example.com", fromName: "Team" }),
      } satisfies Record<string, unknown> as unknown as SendBatchDeps,
      { broadcastId: "b10", batchIndex: batchEvents[1]?.batchIndex, runKey: batchEvents[1]?.runKey, claimLimit: 2 },
    ).catch((e: unknown) => e);

    // Second batch threw a retryable error (generic Error, not NonRetriableError)
    expect(batchErr).toBeInstanceOf(Error);
    expect(batchErr).not.toBeInstanceOf(NonRetriableError);

    // First batch sends are "sent"
    const sentSends = store.broadcast_sends.filter((s) => s.status === "sent");
    expect(sentSends).toHaveLength(2);

    // Second batch sends reverted to "pending"
    const pendingSends = store.broadcast_sends.filter((s) => s.status === "pending");
    expect(pendingSends).toHaveLength(2);

    // Broadcast stays "sending" (not finalized because pending rows remain)
    expect(store.broadcasts[0]?.status).toBe("sending");
  });
});

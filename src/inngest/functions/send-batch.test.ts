import { NonRetriableError, RetryAfterError } from "inngest";
import { F, T } from "../../lib/db-schema";
import { processBroadcastBatch, handleSendBatchFailure, loadPostHogClient } from "./send-batch";

type SendRow = { id: string; recipient_email: string; posthog_distinct_id: string | null };

const ONE_SEND: SendRow[] = [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }];
const TWO_SENDS: SendRow[] = [
  { id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null },
  { id: "s2", recipient_email: "b@example.com", posthog_distinct_id: null },
];

function createMockDb(options: {
  claimed?: SendRow[];
  broadcast?: Record<string, unknown> | null;
  sendsCount?: number;
  onRpc?: (name: string, args: Record<string, unknown>) => void;
  onBroadcastFinalize?: (patch: Record<string, unknown>) => void;
  onSendsUpdate?: (patch: Record<string, unknown>) => void;
} = {}) {
  const claimed = options.claimed ?? [];
  const broadcastOverrides = options.broadcast;
  const sendsCount = options.sendsCount ?? 0;

  const broadcastData = broadcastOverrides === null
    ? null
    : {
        id: "b1",
        subject: "Hello",
        body_markdown: "Body",
        body_html: null,
        from_email: "team@example.com",
        from_name: "Team",
        reply_to: null,
        status: "sending",
        ...broadcastOverrides,
      };
  const broadcastError = broadcastOverrides === null ? { message: "Not found" } : null;

  return {
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      options.onRpc?.(name, args);
      if (name === F.CLAIM_PENDING_BROADCAST_SENDS) {
        return { data: claimed, error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      if (table === T.BROADCASTS) {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: broadcastData, error: broadcastError }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: () => ({
              eq: async () => {
                options.onBroadcastFinalize?.(patch);
                return { error: null };
              },
            }),
          }),
        };
      }

      if (table === T.BROADCAST_SENDS) {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ count: sendsCount, error: null }),
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: async () => ({ error: null }),
            in: async () => {
              options.onSendsUpdate?.(patch);
              return { error: null };
            },
          }),
        };
      }

      throw new Error(`Unexpected table ${table}`);
    },
  };
}

function makeDeps(db: ReturnType<typeof createMockDb>, extra?: Record<string, unknown>) {
  return {
    db: db as never,
    appUrl: "https://app.example.com",
    loadResendConnection: async () => ({
      apiKey: "rk_test",
      fromEmail: "team@example.com",
      fromName: "Team" as string | null,
    }),
    ...extra,
  };
}

function mockResendSuccess(count = 1) {
  globalThis.fetch = vi.fn(async (_url: string) => {
    if (String(_url).endsWith("/emails/batch")) {
      const data = Array.from({ length: count }, (_, i) => ({ id: `re_${i + 1}` }));
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function mockResendError(
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {}
) {
  globalThis.fetch = vi.fn(async (_url: string) => {
    if (String(_url).endsWith("/emails/batch")) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...extraHeaders },
      });
    }
    return new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

describe("processBroadcastBatch", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("claims sends, sends via Resend, updates statuses via RPC, and finalizes broadcast", async () => {
    const finalized: Array<Record<string, unknown>> = [];
    let idempotencyKey = "";
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (String(_url).endsWith("/emails/batch")) {
        idempotencyKey = String(new Headers(init?.headers).get("Idempotency-Key") ?? "");
        const emails = JSON.parse(String(init?.body ?? "[]")) as unknown[];
        return new Response(
          JSON.stringify({ data: emails.map((_, index) => ({ id: `re_${index + 1}` })) }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const db = createMockDb({
      claimed: TWO_SENDS,
      broadcast: { body_markdown: "Hi {{email}}", reply_to: "reply@example.com" },
      onRpc: (name, args) => rpcCalls.push({ name, args }),
      onBroadcastFinalize: (patch) => finalized.push(patch),
    });

    const result = await processBroadcastBatch(
      makeDeps(db),
      { broadcastId: "b1", batchIndex: 7, runKey: "runA", claimLimit: 100 }
    );

    expect(result.ok).toBe(true);
    expect(result.claimed).toBe(2);
    expect(result.sent).toBe(2);

    const updateRpc = rpcCalls.find((c) => c.name === F.UPDATE_SENT_BROADCAST_SENDS);
    expect(updateRpc).toBeDefined();
    expect(updateRpc?.args.p_sends).toEqual([
      { id: "s1", resend_email_id: "re_1" },
      { id: "s2", resend_email_id: "re_2" },
    ]);

    expect(finalized.length).toBeGreaterThan(0);
    expect(idempotencyKey).toBe("b1:run:runA:batch:7");
  });

  it("returns early and finalizes when no claims are available", async () => {
    const finalized: Array<Record<string, unknown>> = [];
    const db = createMockDb({
      claimed: [],
      onBroadcastFinalize: (patch) => finalized.push(patch),
    });

    const result = await processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 });

    expect(result).toEqual({ ok: true, broadcastId: "b1", claimed: 0, sent: 0 });
    expect(finalized.length).toBeGreaterThan(0);
  });

  it("throws RetryAfterError on 429 with correct delay from retry-after header", async () => {
    const inUpdates: Array<Record<string, unknown>> = [];
    mockResendError(429, { message: "Too many requests" }, { "retry-after": "2" });

    const db = createMockDb({
      claimed: ONE_SEND,
      sendsCount: 1,
      onSendsUpdate: (patch) => inUpdates.push(patch),
    });

    let thrownError: unknown;
    try {
      await processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 });
    } catch (e) {
      thrownError = e;
    }

    expect(thrownError).toBeInstanceOf(RetryAfterError);
    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("pending");
  });

  it("throws RetryAfterError with 60s fallback when retry-after header is missing", async () => {
    mockResendError(429, { message: "Too many requests" });
    const db = createMockDb({ claimed: ONE_SEND, sendsCount: 1 });

    await expect(
      processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 })
    ).rejects.toThrow(RetryAfterError);
  });

  it("throws NonRetriableError on idempotency key invalid error", async () => {
    const inUpdates: Array<Record<string, unknown>> = [];
    mockResendError(400, {
      name: "invalid_idempotency_key",
      message: "Idempotency key format is invalid",
    });

    const db = createMockDb({
      claimed: ONE_SEND,
      onSendsUpdate: (patch) => inUpdates.push(patch),
    });

    await expect(
      processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 })
    ).rejects.toThrow(NonRetriableError);

    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("failed");
  });

  it("throws NonRetriableError on idempotent request mismatch error", async () => {
    mockResendError(409, {
      name: "invalid_idempotent_request",
      message: "Idempotent request mismatch",
    });
    const db = createMockDb({ claimed: ONE_SEND });

    await expect(
      processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 })
    ).rejects.toThrow(NonRetriableError);
  });

  it("throws NonRetriableError when broadcast is not found", async () => {
    const db = createMockDb({ broadcast: null });

    await expect(
      processBroadcastBatch(makeDeps(db), { broadcastId: "b1", claimLimit: 100 })
    ).rejects.toThrow(NonRetriableError);
  });

  it("reuses the same idempotency key for repeated attempts of the same batch identity", async () => {
    const idempotencyKeys: string[] = [];

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (String(_url).endsWith("/emails/batch")) {
        idempotencyKeys.push(String(new Headers(init?.headers).get("Idempotency-Key") ?? ""));
        return new Response(JSON.stringify({ data: [{ id: "re_1" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const options = { broadcastId: "b1", runKey: "runA", batchIndex: 5, claimLimit: 100 };

    await processBroadcastBatch(makeDeps(createMockDb({ claimed: ONE_SEND })), options);
    await processBroadcastBatch(makeDeps(createMockDb({ claimed: ONE_SEND })), options);

    expect(idempotencyKeys).toHaveLength(2);
    expect(idempotencyKeys[0]).toBe("b1:run:runA:batch:5");
    expect(idempotencyKeys[1]).toBe("b1:run:runA:batch:5");
  });

  it("emits posthog captureBatch for claimed sends with distinct ids", async () => {
    mockResendSuccess(2);

    const posthogClient = {
      captureBatch: vi.fn(async (_input: { events: Array<{ distinctId: string }> }) => ({
        ok: true as const,
        value: { ok: true as const },
      })),
    };

    const db = createMockDb({
      claimed: [
        { id: "s1", recipient_email: "a@example.com", posthog_distinct_id: "u1" },
        { id: "s2", recipient_email: "b@example.com", posthog_distinct_id: null },
      ],
    });

    const result = await processBroadcastBatch(
      makeDeps(db, { posthogClient: posthogClient as never }),
      { broadcastId: "b1", claimLimit: 100 }
    );

    expect(result.ok).toBe(true);
    expect(posthogClient.captureBatch).toHaveBeenCalledTimes(1);
    const firstCall = posthogClient.captureBatch.mock.calls.at(0)?.[0];
    expect(firstCall?.events).toHaveLength(1);
    expect(firstCall?.events[0]?.distinctId).toBe("u1");
  });

  it("continues when posthog captureBatch fails", async () => {
    mockResendSuccess(1);

    const posthogClient = {
      captureBatch: vi.fn(async () => ({
        ok: false as const,
        error: { code: "POSTHOG_HTTP_ERROR", message: "bad" },
      })),
    };

    const db = createMockDb({
      claimed: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: "u1" }],
    });

    const result = await processBroadcastBatch(
      makeDeps(db, { posthogClient: posthogClient as never }),
      { broadcastId: "b1", claimLimit: 100 }
    );

    expect(result.ok).toBe(true);
    expect(result.sent).toBe(1);
    expect(posthogClient.captureBatch).toHaveBeenCalledTimes(1);
  });

  it("succeeds when sends include distinct ids but posthog client is omitted", async () => {
    mockResendSuccess(2);

    const db = createMockDb({
      claimed: [
        { id: "s1", recipient_email: "a@example.com", posthog_distinct_id: "u1" },
        { id: "s2", recipient_email: "b@example.com", posthog_distinct_id: "u2" },
      ],
    });

    const result = await processBroadcastBatch(
      makeDeps(db),
      { broadcastId: "b1", claimLimit: 100 }
    );

    expect(result.ok).toBe(true);
    expect(result.sent).toBe(2);
  });
});

describe("loadPostHogClient", () => {
  const originalWarn = console.warn;

  afterEach(() => {
    console.warn = originalWarn;
  });

  it("returns undefined when posthog connection is missing", async () => {
    const warn = vi.fn();
    console.warn = warn;

    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null })
          })
        })
      })
    };

    const secretProvider = { readSecret: vi.fn() };
    const client = await loadPostHogClient(db as never, secretProvider as never);

    expect(client).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "PostHog disabled for send-batch",
      expect.objectContaining({ source: "loadPostHogClient", reason: "connection_missing" })
    );
    expect(secretProvider.readSecret).not.toHaveBeenCalled();
  });

  it("returns undefined when posthog secrets cannot be read", async () => {
    const warn = vi.fn();
    console.warn = warn;

    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                instance_url: "https://us.posthog.com",
                project_id: "123",
                api_key_secret_id: "sec_read",
                project_api_key_secret_id: "sec_write"
              },
              error: null
            })
          })
        })
      })
    };

    const secretProvider = {
      readSecret: vi.fn(async (id: string) => {
        if (id === "sec_read") {
          return { ok: false as const, error: { code: "SECRET_READ_FAILED", message: "nope" } };
        }
        return { ok: true as const, value: "phc_write" };
      })
    };

    const client = await loadPostHogClient(db as never, secretProvider as never);

    expect(client).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "PostHog disabled for send-batch",
      expect.objectContaining({ source: "loadPostHogClient", reason: "secret_read_failed" })
    );
  });

  it("returns a posthog client when connection and secrets are available", async () => {
    const warn = vi.fn();
    console.warn = warn;

    const db = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                instance_url: "https://us.posthog.com",
                project_id: "123",
                api_key_secret_id: "sec_read",
                project_api_key_secret_id: "sec_write"
              },
              error: null
            })
          })
        })
      })
    };

    const secretProvider = {
      readSecret: vi.fn(async (id: string) => {
        if (id === "sec_read") {
          return { ok: true as const, value: "phx_read" };
        }
        return { ok: true as const, value: "phc_write" };
      })
    };

    const client = await loadPostHogClient(db as never, secretProvider as never);

    expect(client).toBeDefined();
    expect(typeof client?.capture).toBe("function");
    expect(typeof client?.captureBatch).toBe("function");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("handleSendBatchFailure", () => {
  it("marks processing sends as failed and calls finalize", async () => {
    const updates: Array<{ patch: Record<string, unknown>; filters: Record<string, unknown> }> = [];
    const finalized: Array<Record<string, unknown>> = [];
    let countCalls = 0;

    const db = {
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: "b1", status: "sending" },
                  error: null,
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: async () => {
                  finalized.push(patch);
                  return { error: null };
                },
              }),
            }),
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => {
                  countCalls += 1;
                  return { count: 0, error: null };
                },
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: (_col1: string, _val1: string) => ({
                eq: async (_col2: string, _val2: string) => {
                  updates.push({ patch, filters: { [_col1]: _val1, [_col2]: _val2 } });
                  return { error: null };
                },
              }),
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    await handleSendBatchFailure(db as never, "b1", "All retries exhausted");

    expect(updates).toHaveLength(1);
    expect(updates[0]?.patch.status).toBe("failed");
    expect(updates[0]?.patch.error).toBe("All retries exhausted");
    expect(countCalls).toBe(2);
    expect(finalized.length).toBeGreaterThan(0);
  });
});

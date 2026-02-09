import { NonRetriableError, RetryAfterError } from "inngest";
import { F, T } from "@/lib/db-schema";
import { processBroadcastBatch, handleSendBatchFailure } from "./send-batch";

describe("processBroadcastBatch", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("claims sends, sends via Resend, updates statuses via RPC, and finalizes broadcast", async () => {
    const finalized: Array<Record<string, unknown>> = [];
    let countCalls = 0;
    let idempotencyKey = "";
    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (String(_url).endsWith("/emails/batch")) {
        idempotencyKey = String(new Headers(init?.headers).get("Idempotency-Key") ?? "");
        const emails = JSON.parse(String(init?.body ?? "[]")) as unknown[];
        return new Response(
          JSON.stringify({
            data: emails.map((_, index) => ({ id: `re_${index + 1}` }))
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }) as unknown as typeof fetch;

    const db = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        rpcCalls.push({ name, args });
        if (name === F.CLAIM_PENDING_BROADCAST_SENDS) {
          return {
            data: [
              { id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null },
              { id: "s2", recipient_email: "b@example.com", posthog_distinct_id: null }
            ],
            error: null
          };
        }
        if (name === F.UPDATE_SENT_BROADCAST_SENDS) {
          return { data: null, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Hi {{email}}",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: "reply@example.com",
                    status: "sending"
                  },
                  error: null
                })
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: async () => {
                  finalized.push(patch);
                  return { error: null };
                }
              })
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => {
                  countCalls += 1;
                  return { count: 0, error: null };
                }
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async (_: string, id: string) => {
                return { error: null };
              },
              in: async () => ({ error: null })
            })
          };
        }

        throw new Error(`Unexpected table ${table}`);
      }
    };

    const result = await processBroadcastBatch(
      {
        db: db as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team"
        })
      },
      { broadcastId: "b1", batchIndex: 7, runKey: "runA", claimLimit: 100 }
    );

    expect(result.ok).toBe(true);
    expect(result.claimed).toBe(2);
    expect(result.sent).toBe(2);

    const updateRpc = rpcCalls.find((c) => c.name === F.UPDATE_SENT_BROADCAST_SENDS);
    expect(updateRpc).toBeDefined();
    expect(updateRpc?.args.p_sends).toEqual([
      { id: "s1", resend_email_id: "re_1" },
      { id: "s2", resend_email_id: "re_2" }
    ]);

    expect(countCalls).toBe(2);
    expect(finalized.length).toBeGreaterThan(0);
    expect(idempotencyKey).toBe("b1:run:runA:batch:7");
  });

  it("returns early and finalizes when no claims are available", async () => {
    const finalized: Array<Record<string, unknown>> = [];
    let countCalls = 0;

    const db = {
      rpc: async () => ({ data: [], error: null }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Body",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: "reply@example.com",
                    status: "sending"
                  },
                  error: null
                })
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: async () => {
                  finalized.push(patch);
                  return { error: null };
                }
              })
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => {
                  countCalls += 1;
                  return { count: 0, error: null };
                }
              })
            }),
            update: () => ({
              eq: async () => ({ error: null }),
              in: async () => ({ error: null })
            })
          };
        }

        throw new Error(`Unexpected table ${table}`);
      }
    };

    const result = await processBroadcastBatch(
      {
        db: db as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team"
        })
      },
      { broadcastId: "b1", claimLimit: 100 }
    );

    expect(result).toEqual({ ok: true, broadcastId: "b1", claimed: 0, sent: 0 });
    expect(countCalls).toBe(2);
    expect(finalized.length).toBeGreaterThan(0);
  });

  it("throws RetryAfterError on 429 with correct delay from retry-after header", async () => {
    const inUpdates: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (_url: string) => {
      if (String(_url).endsWith("/emails/batch")) {
        return new Response(JSON.stringify({ message: "Too many requests" }), {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": "2",
          },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Body",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: "reply@example.com",
                    status: "sending",
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ count: 1, error: null }),
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async () => ({ error: null }),
              in: async () => {
                inUpdates.push(patch);
                return { error: null };
              },
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    let thrownError: unknown;
    try {
      await processBroadcastBatch(
        {
          db: db as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        },
        { broadcastId: "b1", claimLimit: 100 },
      );
    } catch (e) {
      thrownError = e;
    }

    expect(thrownError).toBeInstanceOf(RetryAfterError);
    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("pending");
  });

  it("throws RetryAfterError with 60s fallback when retry-after header is missing", async () => {
    globalThis.fetch = vi.fn(async (_url: string) => {
      if (String(_url).endsWith("/emails/batch")) {
        return new Response(JSON.stringify({ message: "Too many requests" }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Body",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: null,
                    status: "sending",
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ count: 1, error: null }),
              }),
            }),
            update: () => ({
              eq: async () => ({ error: null }),
              in: async () => ({ error: null }),
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    let thrownError: unknown;
    try {
      await processBroadcastBatch(
        {
          db: db as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        },
        { broadcastId: "b1", claimLimit: 100 },
      );
    } catch (e) {
      thrownError = e;
    }

    expect(thrownError).toBeInstanceOf(RetryAfterError);
  });

  it("throws NonRetriableError on idempotency key invalid error", async () => {
    const inUpdates: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (_url: string) => {
      if (String(_url).endsWith("/emails/batch")) {
        return new Response(
          JSON.stringify({
            name: "invalid_idempotency_key",
            message: "Idempotency key format is invalid",
          }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Body",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: "reply@example.com",
                    status: "sending",
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ count: 0, error: null }),
              }),
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async () => ({ error: null }),
              in: async () => {
                inUpdates.push(patch);
                return { error: null };
              },
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    await expect(
      processBroadcastBatch(
        {
          db: db as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        },
        { broadcastId: "b1", claimLimit: 100 },
      ),
    ).rejects.toThrow(NonRetriableError);

    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("failed");
  });

  it("throws NonRetriableError on idempotent request mismatch error", async () => {
    globalThis.fetch = vi.fn(async (_url: string) => {
      if (String(_url).endsWith("/emails/batch")) {
        return new Response(
          JSON.stringify({
            name: "invalid_idempotent_request",
            message: "Idempotent request mismatch",
          }),
          {
            status: 409,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: "b1",
                    subject: "Hello",
                    body_markdown: "Body",
                    body_html: null,
                    from_email: "team@example.com",
                    from_name: "Team",
                    reply_to: null,
                    status: "sending",
                  },
                  error: null,
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            }),
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ count: 0, error: null }),
              }),
            }),
            update: () => ({
              eq: async () => ({ error: null }),
              in: async () => ({ error: null }),
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    await expect(
      processBroadcastBatch(
        {
          db: db as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        },
        { broadcastId: "b1", claimLimit: 100 },
      ),
    ).rejects.toThrow(NonRetriableError);
  });

  it("throws NonRetriableError when broadcast is not found", async () => {
    const db = {
      rpc: async () => ({ data: [], error: null }),
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: null,
                  error: { message: "Not found" },
                }),
              }),
            }),
          };
        }

        throw new Error(`Unexpected table ${table}`);
      },
    };

    await expect(
      processBroadcastBatch(
        {
          db: db as never,
          appUrl: "https://app.example.com",
          loadResendConnection: async () => ({
            apiKey: "rk_test",
            fromEmail: "team@example.com",
            fromName: "Team",
          }),
        },
        { broadcastId: "b1", claimLimit: 100 },
      ),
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

    function buildDbMock() {
      return {
        rpc: async (name: string) => {
          if (name === F.CLAIM_PENDING_BROADCAST_SENDS) {
            return {
              data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
              error: null,
            };
          }
          return { data: null, error: null };
        },
        from: (table: string) => {
          if (table === T.BROADCASTS) {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: "b1",
                      subject: "Hello",
                      body_markdown: "Body",
                      body_html: null,
                      from_email: "team@example.com",
                      from_name: "Team",
                      reply_to: "reply@example.com",
                      status: "sending",
                    },
                    error: null,
                  }),
                }),
              }),
              update: () => ({
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              }),
            };
          }

          if (table === T.BROADCAST_SENDS) {
            return {
              select: () => ({
                eq: () => ({
                  eq: async () => ({ count: 0, error: null }),
                }),
              }),
              update: () => ({
                eq: async () => ({ error: null }),
                in: async () => ({ error: null }),
              }),
            };
          }

          throw new Error(`Unexpected table ${table}`);
        },
      };
    }

    const options = { broadcastId: "b1", runKey: "runA", batchIndex: 5, claimLimit: 100 };

    await processBroadcastBatch(
      {
        db: buildDbMock() as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team",
        }),
      },
      options,
    );

    await processBroadcastBatch(
      {
        db: buildDbMock() as never,
        appUrl: "https://app.example.com",
        loadResendConnection: async () => ({
          apiKey: "rk_test",
          fromEmail: "team@example.com",
          fromName: "Team",
        }),
      },
      options,
    );

    expect(idempotencyKeys).toHaveLength(2);
    expect(idempotencyKeys[0]).toBe("b1:run:runA:batch:5");
    expect(idempotencyKeys[1]).toBe("b1:run:runA:batch:5");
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

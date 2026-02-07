import { processBroadcastBatch } from "./send-batch";

describe("processBroadcastBatch", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("claims sends, sends via Resend, updates statuses, and finalizes broadcast", async () => {
    const sendUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const finalized: Array<Record<string, unknown>> = [];
    let countCalls = 0;
    let idempotencyKey = "";

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      if (String(_url).endsWith("/emails/batch")) {
        idempotencyKey = String(new Headers(init?.headers).get("Idempotency-Key") ?? "");
        const body = JSON.parse(String(init?.body ?? "{}")) as { emails: unknown[] };
        return new Response(
          JSON.stringify({
            data: body.emails.map((_, index) => ({ id: `re_${index + 1}` }))
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }) as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [
          { id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null },
          { id: "s2", recipient_email: "b@example.com", posthog_distinct_id: null }
        ],
        error: null
      }),
      from: (table: string) => {
        if (table === "broadcasts") {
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

        if (table === "broadcast_sends") {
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
                sendUpdates.push({ id, patch });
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
    expect(sendUpdates).toHaveLength(2);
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
        if (table === "broadcasts") {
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

        if (table === "broadcast_sends") {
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

  it("requeues claimed rows and throws on retryable resend failures", async () => {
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
    }) as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === "broadcasts") {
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

        if (table === "broadcast_sends") {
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
    ).rejects.toThrow("transient failure");

    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("pending");
  });

  it("marks claimed rows failed and returns success on non-retryable resend failures", async () => {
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
    }) as typeof fetch;

    const db = {
      rpc: async () => ({
        data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
        error: null,
      }),
      from: (table: string) => {
        if (table === "broadcasts") {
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

        if (table === "broadcast_sends") {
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

    const result = await processBroadcastBatch(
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

    expect(result.ok).toBe(true);
    expect(result.sent).toBe(0);
    expect(inUpdates.length).toBeGreaterThan(0);
    expect(inUpdates[0]?.status).toBe("failed");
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
    }) as typeof fetch;

    function buildDbMock() {
      return {
        rpc: async () => ({
          data: [{ id: "s1", recipient_email: "a@example.com", posthog_distinct_id: null }],
          error: null,
        }),
        from: (table: string) => {
          if (table === "broadcasts") {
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

          if (table === "broadcast_sends") {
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

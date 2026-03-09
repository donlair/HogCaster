import { T } from "../../lib/db-schema";
import { orchestrateBroadcastSend } from "./send-broadcast";

function createMember(email: string) {
  return { ok: true as const, value: { distinct_ids: [email], properties: { email } } };
}

describe("orchestrateBroadcastSend", () => {
  it("streams members, enqueues batch events, and marks run completed", async () => {
    const runUpdates: Array<Record<string, unknown>> = [];
    const upserts: unknown[] = [];
    const queued: Array<{ broadcastId: string; batchIndex: number; runKey: string }> = [];

    const db = {
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: "b1", cohort_id: "c1", status: "sending" },
                  error: null
                })
              })
            })
          };
        }

        if (table === T.BROADCAST_RUNS) {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null })
                })
              })
            }),
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: "r1",
                    run_key: "default",
                    status: "running",
                    processed_count: 0,
                    enqueued_count: 0
                  },
                  error: null
                })
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async () => {
                runUpdates.push(patch);
                return { error: null };
              }
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            upsert: async (rows: unknown[]) => {
              upserts.push(...rows);
              return { error: null };
            }
          };
        }

        throw new Error(`Unexpected table ${table}`);
      }
    };

    const posthogClient = {
      async *getAllCohortMembers() {
        yield createMember("a@example.com");
        yield createMember("b@example.com");
        yield createMember("c@example.com");
        yield createMember("d@example.com");
        yield createMember("e@example.com");
      }
    };

    const subscriptionManager = {
      filterSubscribed: async (emails: string[]) => ({ ok: true as const, value: emails })
    };

    const result = await orchestrateBroadcastSend(
      {
        db: db as never,
        posthogClient: posthogClient as never,
        subscriptionManager: subscriptionManager as never,
        enqueueBatchEvent: async (payload) => {
          queued.push(payload);
        }
      },
      {
        broadcastId: "b1",
        chunkSize: 3,
        batchSize: 2
      }
    );

    expect(result.ok).toBe(true);
    expect(result.processed).toBe(5);
    expect(result.enqueued).toBe(5);
    expect(upserts).toHaveLength(5);
    expect(queued).toHaveLength(3);
    expect(queued.map((item) => item.batchIndex)).toEqual([1, 2, 3]);
    expect(runUpdates.at(-1)?.status).toBe("completed");
  });

  it("marks run failed when cohort streaming errors", async () => {
    const runUpdates: Array<Record<string, unknown>> = [];

    const db = {
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: "b1", cohort_id: "c1", status: "sending" },
                  error: null
                })
              })
            })
          };
        }

        if (table === T.BROADCAST_RUNS) {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null })
                })
              })
            }),
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: "r1",
                    run_key: "default",
                    status: "running",
                    processed_count: 0,
                    enqueued_count: 0
                  },
                  error: null
                })
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: async () => {
                runUpdates.push(patch);
                return { error: null };
              }
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            upsert: async () => ({ error: null })
          };
        }

        throw new Error(`Unexpected table ${table}`);
      }
    };

    const posthogClient = {
      async *getAllCohortMembers() {
        yield createMember("a@example.com");
        yield { ok: false as const, error: { message: "upstream down" } };
      }
    };

    const subscriptionManager = {
      filterSubscribed: async (emails: string[]) => ({ ok: true as const, value: emails })
    };

    await expect(
      orchestrateBroadcastSend(
        {
          db: db as never,
          posthogClient: posthogClient as never,
          subscriptionManager: subscriptionManager as never,
          enqueueBatchEvent: async () => undefined
        },
        { broadcastId: "b1", chunkSize: 10, batchSize: 2 }
      )
    ).rejects.toThrow("Failed to stream cohort members");

    expect(runUpdates.at(-1)?.status).toBe("failed");
  });

  it("ignores members with invalid or missing emails", async () => {
    const upserts: unknown[] = [];

    const db = {
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: "b1", cohort_id: "c1", status: "sending" },
                  error: null
                })
              })
            })
          };
        }

        if (table === T.BROADCAST_RUNS) {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null })
                })
              })
            }),
            insert: () => ({
              select: () => ({
                single: async () => ({
                  data: {
                    id: "r1",
                    run_key: "default",
                    status: "running",
                    processed_count: 0,
                    enqueued_count: 0
                  },
                  error: null
                })
              })
            }),
            update: () => ({
              eq: async () => ({ error: null })
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            upsert: async (rows: unknown[]) => {
              upserts.push(...rows);
              return { error: null };
            }
          };
        }

        throw new Error(`Unexpected table ${table}`);
      }
    };

    const posthogClient = {
      async *getAllCohortMembers() {
        yield { ok: true as const, value: { distinct_ids: ["d1"], properties: { email: "good@example.com" } } };
        yield { ok: true as const, value: { distinct_ids: ["d2"], properties: { email: "not-an-email" } } };
        yield { ok: true as const, value: { distinct_ids: ["d3"], properties: {} } };
      }
    };

    const subscriptionManager = {
      filterSubscribed: async (emails: string[]) => ({ ok: true as const, value: emails })
    };

    const result = await orchestrateBroadcastSend(
      {
        db: db as never,
        posthogClient: posthogClient as never,
        subscriptionManager: subscriptionManager as never,
        enqueueBatchEvent: async () => undefined
      },
      { broadcastId: "b1", chunkSize: 10, batchSize: 10 }
    );

    expect(result.ok).toBe(true);
    expect(result.processed).toBe(1);
    expect(result.enqueued).toBe(1);
    expect(upserts).toHaveLength(1);
  });
});

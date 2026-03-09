import { T } from "../../lib/db-schema";
import { err, ok } from "../../lib/result";
import { createBroadcastManager } from "./manager";

function createMockDb(record: { id: string; status: string }) {
  return {
    from: vi.fn((table: string) => {
      if (table !== T.BROADCASTS) {
        throw new Error("unexpected table");
      }

      return {
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            single: vi.fn(async () => ({ data: { ...record, name: "n", subject: "s", body_markdown: "b", cohort_id: "c", total_recipients: 0, batches_completed: 0, total_batches: 0, stats_sent: 0, stats_delivered: 0, stats_opened: 0, stats_clicked: 0, stats_bounced: 0, stats_complained: 0, stats_failed: 0, stats_skipped: 0, created_at: "", updated_at: "" }, error: null }))
          })),
          order: vi.fn(() => ({ range: vi.fn(async () => ({ data: [], count: 0, error: null })) }))
        })),
        insert: vi.fn(() => ({ select: vi.fn(() => ({ single: vi.fn(async () => ({ data: { ...record, name: "n", subject: "s", body_markdown: "b", cohort_id: "c", total_recipients: 0, batches_completed: 0, total_batches: 0, stats_sent: 0, stats_delivered: 0, stats_opened: 0, stats_clicked: 0, stats_bounced: 0, stats_complained: 0, stats_failed: 0, stats_skipped: 0, created_at: "", updated_at: "" }, error: null })) })) })),
        update: vi.fn(() => ({ eq: vi.fn(() => ({ select: vi.fn(() => ({ single: vi.fn(async () => ({ data: { ...record, status: "sending", name: "n", subject: "s", body_markdown: "b", cohort_id: "c", total_recipients: 0, batches_completed: 0, total_batches: 0, stats_sent: 0, stats_delivered: 0, stats_opened: 0, stats_clicked: 0, stats_bounced: 0, stats_complained: 0, stats_failed: 0, stats_skipped: 0, created_at: "", updated_at: "" }, error: null })) })) })) })),
        delete: vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }))
      };
    })
  };
}

describe("broadcast manager", () => {
  it("rejects update for non-draft", async () => {
    const manager = createBroadcastManager({
      db: createMockDb({ id: "1", status: "sent" }) as never,
      posthogClient: { getAllCohortMembers: async function* () {} } as never,
      subscriptionManager: { filterSubscribed: async () => ok([]) } as never
    });

    const result = await manager.update("1", { subject: "new" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_STATE");
  });

  it("marks draft as sending", async () => {
    const manager = createBroadcastManager({
      db: createMockDb({ id: "1", status: "draft" }) as never,
      posthogClient: { getAllCohortMembers: async function* () {} } as never,
      subscriptionManager: { filterSubscribed: async () => ok([]) } as never
    });

    const result = await manager.markSending("1");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.status).toBe("sending");
  });

  it("estimates recipient count through subscription filtering", async () => {
    const manager = createBroadcastManager({
      db: createMockDb({ id: "1", status: "draft" }) as never,
      posthogClient: {
        async *getAllCohortMembers() {
          yield ok({ properties: { email: "a@example.com" } });
          yield ok({ properties: { email: "b@example.com" } });
          yield err({ code: "x", message: "x" });
        }
      } as never,
      subscriptionManager: {
        filterSubscribed: async (emails: string[]) => ok(emails.filter((e) => e.startsWith("a")))
      } as never
    });

    const result = await manager.estimateRecipientCount("c1");
    expect(result.ok).toBe(false);
  });

  it("reverts a sending broadcast to draft", async () => {
    const mockDb = {
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            single: vi.fn(async () => ({ data: { id: "1", status: "sending", name: "n", subject: "s", body_markdown: "b", cohort_id: "c", total_recipients: 0, batches_completed: 0, total_batches: 0, stats_sent: 0, stats_delivered: 0, stats_opened: 0, stats_clicked: 0, stats_bounced: 0, stats_complained: 0, stats_failed: 0, stats_skipped: 0, created_at: "", updated_at: "" }, error: null }))
          }))
        })),
        update: vi.fn(() => ({ eq: vi.fn(() => ({ select: vi.fn(() => ({ single: vi.fn(async () => ({ data: { id: "1", status: "draft", name: "n", subject: "s", body_markdown: "b", cohort_id: "c", total_recipients: 0, batches_completed: 0, total_batches: 0, stats_sent: 0, stats_delivered: 0, stats_opened: 0, stats_clicked: 0, stats_bounced: 0, stats_complained: 0, stats_failed: 0, stats_skipped: 0, created_at: "", updated_at: "" }, error: null })) })) })) }))
      }))
    };

    const manager = createBroadcastManager({
      db: mockDb as never,
      posthogClient: { getAllCohortMembers: async function* () {} } as never,
      subscriptionManager: { filterSubscribed: async () => ok([]) } as never
    });

    const result = await manager.revertToDraft("1");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.status).toBe("draft");
  });

  it("rejects revert for non-sending broadcast", async () => {
    const manager = createBroadcastManager({
      db: createMockDb({ id: "1", status: "draft" }) as never,
      posthogClient: { getAllCohortMembers: async function* () {} } as never,
      subscriptionManager: { filterSubscribed: async () => ok([]) } as never
    });

    const result = await manager.revertToDraft("1");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_STATE");
  });
});

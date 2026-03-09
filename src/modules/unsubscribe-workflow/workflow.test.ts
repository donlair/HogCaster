import { T } from "../../lib/db-schema";
import { ok } from "../../lib/result";
import { createUnsubscribeWorkflow } from "./workflow";

function buildDeps() {
  const db = {
    from: vi.fn((table: string) => {
      if (table === T.BROADCAST_SENDS) {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({
                data: { id: "s1", broadcast_id: "b1", recipient_email: "u@example.com" },
                error: null
              }))
            }))
          }))
        };
      }

      if (table === T.BROADCASTS) {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({ data: { id: "b1", name: "Newsletter" }, error: null }))
            }))
          }))
        };
      }

      throw new Error(`Unexpected table ${table}`);
    })
  };

  const subscriptionManager = {
    isSubscribed: vi.fn(async () => ok(true)),
    unsubscribe: vi.fn(async () => ok(undefined))
  };

  return { db, subscriptionManager };
}

describe("unsubscribe workflow", () => {
  it("loads unsubscribe page context", async () => {
    const deps = buildDeps();
    const workflow = createUnsubscribeWorkflow({ db: deps.db as never, subscriptionManager: deps.subscriptionManager as never });

    const result = await workflow.getUnsubscribePage("s1");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.email).toBe("u@example.com");
      expect(result.value.broadcastName).toBe("Newsletter");
    }
  });

  it("processes unsubscribe", async () => {
    const deps = buildDeps();
    const workflow = createUnsubscribeWorkflow({ db: deps.db as never, subscriptionManager: deps.subscriptionManager as never });

    const result = await workflow.processUnsubscribe("s1");
    expect(result.ok).toBe(true);
    expect(deps.subscriptionManager.unsubscribe).toHaveBeenCalledWith("u@example.com");
  });
});

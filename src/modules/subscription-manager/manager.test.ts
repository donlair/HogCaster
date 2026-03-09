import { createSubscriptionManager, highestPriorityStatus } from "./manager";
import { T } from "../../lib/db-schema";

function mockSupabase(overrides: Record<string, unknown> = {}) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const chain = (table: string) => {
    const methods: Record<string, unknown> = {
      select: (...args: unknown[]) => { calls.push({ table, method: "select", args }); return methods; },
      insert: (...args: unknown[]) => { calls.push({ table, method: "insert", args }); return { error: null }; },
      update: (...args: unknown[]) => { calls.push({ table, method: "update", args }); return methods; },
      eq: (...args: unknown[]) => { calls.push({ table, method: "eq", args }); return methods; },
      gte: (...args: unknown[]) => { calls.push({ table, method: "gte", args }); return methods; },
      maybeSingle: () => {
        calls.push({ table, method: "maybeSingle", args: [] });
        if (table === T.SUBSCRIPTIONS) {
          return { data: { posthog_distinct_id: "user-1" }, error: null };
        }
        return { data: null, error: null };
      },
      ...overrides
    };
    // For count queries, attach count to the chain itself
    if (overrides.count !== undefined) {
      Object.assign(methods, { count: overrides.count, error: null });
    }
    return methods;
  };
  return { from: (table: string) => chain(table), _calls: calls };
}

describe("soft bounce threshold sets soft_bounced not bounced", () => {
  it("sets soft_bounced (not bounced) after 3 soft bounces in 7 days", async () => {
    const updateArgs: unknown[] = [];
    const db = mockSupabase({
      count: 3,
      update: (...args: unknown[]) => {
        updateArgs.push(...args);
        return {
          eq: () => ({ error: null }),
          error: null
        };
      },
      maybeSingle: function (this: { table?: string }) {
        return { data: { posthog_distinct_id: "user-1" }, error: null };
      }
    });

    const manager = createSubscriptionManager(db as never);
    const result = await manager.processDeliveryEvent("test@example.com", "bounce_soft");

    expect(result.ok).toBe(true);
    // The update should use soft_bounced, not bounced
    const statusUpdate = updateArgs[0] as Record<string, unknown>;
    expect(statusUpdate.status).toBe("soft_bounced");
    expect(statusUpdate).not.toHaveProperty("bounced_at");
    expect(statusUpdate).toHaveProperty("soft_bounced_at");
  });

  it("does not promote to soft_bounced below 3-strike threshold", async () => {
    const updateArgs: unknown[] = [];
    const db = mockSupabase({
      count: 2,
      update: (...args: unknown[]) => {
        updateArgs.push(...args);
        return {
          eq: () => ({ error: null }),
          error: null
        };
      },
      maybeSingle: function (this: { table?: string }) {
        return { data: { posthog_distinct_id: "user-1" }, error: null };
      }
    });

    const manager = createSubscriptionManager(db as never);
    const result = await manager.processDeliveryEvent("test@example.com", "bounce_soft");

    expect(result.ok).toBe(true);
    // Below threshold: bounce is recorded but subscription status is NOT updated
    expect(updateArgs).toHaveLength(0);
  });
});

describe("subscription status precedence", () => {
  it("prefers complained over all statuses", () => {
    const status = highestPriorityStatus(["subscribed", "complained", "unsubscribed"]);
    expect(status).toBe("complained");
  });

  it("prefers bounced over unsubscribed", () => {
    const status = highestPriorityStatus(["unsubscribed", "bounced", "subscribed"]);
    expect(status).toBe("bounced");
  });

  it("falls back to subscribed", () => {
    const status = highestPriorityStatus(["subscribed"]);
    expect(status).toBe("subscribed");
  });
});

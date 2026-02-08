import { purgeExpiredData } from "./purge-expired-data";

describe("purgeExpiredData", () => {
  it("uses correct retention windows and returns counts", async () => {
    const calls: Array<{ table: string; column: string; cutoff: string }> = [];

    const db = {
      from: (table: string) => ({
        delete: () => ({
          lt: (column: string, cutoff: string) => {
            calls.push({ table, column, cutoff });
            return {
              select: async () => ({ data: Array(table === "broadcast_sends" ? 3 : table === "webhook_events" ? 2 : 1).fill({ id: "x" }) })
            };
          }
        })
      })
    };

    const now = new Date("2026-02-07T12:00:00.000Z");
    const result = await purgeExpiredData(db as never, now);

    expect(result).toEqual({ broadcast_sends: 3, webhook_events: 2, soft_bounces: 1 });

    const byTable = Object.fromEntries(calls.map((entry) => [entry.table, entry]));
    expect(byTable.broadcast_sends?.column).toBe("created_at");
    expect(byTable.webhook_events?.column).toBe("processed_at");
    expect(byTable.soft_bounces?.column).toBe("bounced_at");

    expect(byTable.broadcast_sends?.cutoff).toBe("2025-11-09T12:00:00.000Z");
    expect(byTable.webhook_events?.cutoff).toBe("2026-01-08T12:00:00.000Z");
    expect(byTable.soft_bounces?.cutoff).toBe("2026-01-08T12:00:00.000Z");
  });
});

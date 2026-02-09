import {
  extractDistinctId,
  isUnsubscribeEvent,
  mapEventName,
  normalizeTags,
  transformWebhookEvent
} from "./transformer";

describe("event forwarder", () => {
  it("maps event names", () => {
    expect(mapEventName("email.delivered")).toBe("email_delivered");
    expect(mapEventName("email.unknown")).toBe("unknown_event");
  });

  it("extracts distinct_id", () => {
    expect(
      extractDistinctId({
        type: "email.sent",
        createdAt: new Date().toISOString(),
        data: { emailId: "e1", to: ["a@b.com"], tags: { distinct_id: "u1" } }
      })
    ).toBe("u1");
  });

  it("normalizes tags array shape", () => {
    expect(
      normalizeTags([
        { name: "distinct_id", value: "u1" },
        { name: "broadcast_id", value: "b1" }
      ])
    ).toEqual({ distinct_id: "u1", broadcast_id: "b1" });
  });

  it("detects unsubscribe events", () => {
    expect(
      isUnsubscribeEvent({
        type: "email.complained",
        createdAt: new Date().toISOString(),
        data: { emailId: "e1", to: ["a@b.com"] }
      })
    ).toBe(true);
  });

  it("builds posthog event payload", () => {
    const result = transformWebhookEvent(
      {
        type: "email.delivered",
        createdAt: "2026-02-07T10:00:00.000Z",
        data: {
          emailId: "e1",
          to: ["a@b.com"],
          subject: "Hello",
          tags: { distinct_id: "u1", broadcast_id: "b1" }
        }
      },
      { broadcast_id: "b1", recipient_email: "a@b.com" }
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.event).toBe("email_delivered");
      expect(result.value.properties.$set).toEqual({ last_email_delivered_at: "2026-02-07T10:00:00.000Z" });
    }
  });
});

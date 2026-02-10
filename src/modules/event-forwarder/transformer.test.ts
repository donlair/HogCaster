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

  it("includes click data in posthog event", () => {
    const result = transformWebhookEvent(
      {
        type: "email.clicked",
        createdAt: "2026-02-10T12:00:00.000Z",
        data: {
          emailId: "e1",
          to: ["a@b.com"],
          subject: "Hello",
          tags: { distinct_id: "u1", broadcast_id: "b1" },
          click: {
            link: "https://example.com/promo",
            ipAddress: "1.2.3.4",
            userAgent: "Mozilla/5.0",
            timestamp: "2026-02-10T12:00:01.000Z"
          }
        }
      },
      { recipient_email: "a@b.com" }
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.event).toBe("email_clicked");
      expect(result.value.properties.click_url).toBe("https://example.com/promo");
      expect(result.value.properties.click_ip).toBe("1.2.3.4");
      expect(result.value.properties.click_user_agent).toBe("Mozilla/5.0");
      expect(result.value.properties.click_timestamp).toBe("2026-02-10T12:00:01.000Z");
    }
  });

  it("includes bounce data in posthog event", () => {
    const result = transformWebhookEvent(
      {
        type: "email.bounced",
        createdAt: "2026-02-10T12:00:00.000Z",
        data: {
          emailId: "e1",
          to: ["a@b.com"],
          tags: { distinct_id: "u1" },
          bounce: {
            type: "Permanent",
            subType: "Suppressed",
            message: "Mailbox does not exist",
            diagnosticCode: "smtp; 550 5.1.1 user unknown"
          }
        }
      },
      { recipient_email: "a@b.com" }
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.event).toBe("email_bounced");
      expect(result.value.properties.bounce_type).toBe("Permanent");
      expect(result.value.properties.bounce_sub_type).toBe("Suppressed");
      expect(result.value.properties.bounce_message).toBe("Mailbox does not exist");
      expect(result.value.properties.bounce_diagnostic_code).toBe("smtp; 550 5.1.1 user unknown");
    }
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

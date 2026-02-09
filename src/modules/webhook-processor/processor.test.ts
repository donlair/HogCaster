import crypto from "node:crypto";
import { T } from "@/lib/db-schema";
import type { PostHogClient } from "@/modules/posthog-client";
import { createWebhookProcessor } from "./processor";

function makeSvixSecret(): string {
  return `whsec_${Buffer.from("0123456789abcdef0123456789abcdef", "utf-8").toString("base64")}`;
}

function sign(secret: string, id: string, timestamp: string, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const payload = `${id}.${timestamp}.${body}`;
  const digest = crypto.createHmac("sha256", key).update(payload).digest("base64");
  return `v1,${digest}`;
}

function createDeps() {
  const capture = vi.fn<PostHogClient["capture"]>(async () => ({
    ok: true as const,
    value: { ok: true as const }
  }));
  const posthogClient = { capture };

  const db = {
    from: vi.fn((table: string) => {
      if (table === T.WEBHOOK_EVENTS) {
        return {
          insert: vi.fn(async () => ({ error: null }))
        };
      }

      if (table === T.BROADCAST_SENDS) {
        return {
          update: vi.fn(() => ({
            eq: vi.fn(() => ({
              select: vi.fn(() => ({
                maybeSingle: vi.fn(async () => ({ data: { recipient_email: "a@example.com" }, error: null }))
              }))
            }))
          }))
        };
      }

      throw new Error(`Unexpected table ${table}`);
    })
  };

  const subscriptionManager = {
    processDeliveryEvent: vi.fn(async () => ({ ok: true }))
  };

  return { db, subscriptionManager, posthogClient, capture };
}

describe("webhook processor", () => {
  it("verifies signatures and processes events", async () => {
    const deps = createDeps();
    const secret = makeSvixSecret();
    const processor = createWebhookProcessor({
      db: deps.db as never,
      subscriptionManager: deps.subscriptionManager as never,
      posthogClient: deps.posthogClient as never,
      webhookSecret: secret
    });

    const id = "msg_1";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "resend_1", to: ["a@example.com"], tags: { distinct_id: "u1" } }
    });

    const headers = new Headers({
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": sign(secret, id, timestamp, body)
    });

    const result = await processor.process(body, headers);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.isDuplicate).toBe(false);
      expect(result.value.event.type).toBe("email.delivered");
    }
    expect(deps.capture).toHaveBeenCalledTimes(1);
  });

  it("rejects stale replay timestamp", async () => {
    const deps = createDeps();
    const secret = makeSvixSecret();
    const processor = createWebhookProcessor({
      db: deps.db as never,
      subscriptionManager: deps.subscriptionManager as never,
      posthogClient: deps.posthogClient as never,
      webhookSecret: secret,
      maxAgeSeconds: 5
    });

    const id = "msg_2";
    const timestamp = String(Math.floor(Date.now() / 1000) - 1000);
    const body = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "resend_2", to: ["a@example.com"] }
    });

    const headers = new Headers({
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": sign(secret, id, timestamp, body)
    });

    const result = await processor.verifyOnly(body, headers);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("EXPIRED_TIMESTAMP");
    }
  });

  it("handles duplicate event id", async () => {
    const secret = makeSvixSecret();

    const db = {
      from: vi.fn((table: string) => {
        if (table === T.WEBHOOK_EVENTS) {
          return {
            insert: vi.fn(async () => ({ error: { code: "23505", message: "duplicate" } }))
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            update: vi.fn(() => ({
              eq: vi.fn(() => ({
                select: vi.fn(() => ({
                  maybeSingle: vi.fn(async () => ({ data: null, error: null }))
                }))
              }))
            }))
          };
        }

        throw new Error(`Unexpected table ${table}`);
      })
    };

    const processor = createWebhookProcessor({
      db: db as never,
      subscriptionManager: { processDeliveryEvent: vi.fn(async () => ({ ok: true })) } as never,
      posthogClient: { capture: vi.fn(async () => ({ ok: true as const, value: { ok: true as const } })) } as never,
      webhookSecret: secret
    });

    const id = "msg_3";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "resend_3", to: ["a@example.com"] }
    });

    const headers = new Headers({
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": sign(secret, id, timestamp, body)
    });

    const result = await processor.process(body, headers);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.isDuplicate).toBe(true);
    }
  });

  it("does not fail processing when posthog capture fails", async () => {
    const deps = createDeps();
    deps.capture.mockImplementation(async () => ({
      ok: false as const,
      error: { code: "POSTHOG_HTTP_ERROR", message: "bad", context: {} }
    }));

    const secret = makeSvixSecret();
    const processor = createWebhookProcessor({
      db: deps.db as never,
      subscriptionManager: deps.subscriptionManager as never,
      posthogClient: deps.posthogClient as never,
      webhookSecret: secret
    });

    const id = "msg_4";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "resend_4", to: ["a@example.com"], tags: { distinct_id: "u1" } }
    });

    const headers = new Headers({
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": sign(secret, id, timestamp, body)
    });

    const result = await processor.process(body, headers);
    expect(result.ok).toBe(true);
  });
});

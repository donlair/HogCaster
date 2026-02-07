import "./load-env";
import { expect, test } from "@playwright/test";
import { Webhook } from "svix";

function env(name: string): string | null {
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

test.describe("webhook e2e", () => {
  test("accepts valid svix-signed resend webhook", async ({ request, baseURL }) => {
    const webhookSecret = env("E2E_WEBHOOK_SECRET");
    const resendEmailId = env("E2E_RESEND_EMAIL_ID") ?? "email_test_123";

    test.skip(
      !webhookSecret,
      "Set E2E_WEBHOOK_SECRET (must match app RESEND_WEBHOOK_SECRET) to run webhook E2E."
    );

    const wh = new Webhook(webhookSecret ?? "");
    const msgId = `msg_${Date.now()}`;
    const timestamp = new Date();
    const payload = JSON.stringify({
      type: "email.delivered",
      created_at: timestamp.toISOString(),
      data: {
        email_id: resendEmailId,
        to: ["delivered@resend.dev"],
      },
    });

    const signature = wh.sign(msgId, timestamp, payload);
    const response = await request.post(`${baseURL}/api/webhooks/resend`, {
      headers: {
        "content-type": "application/json",
        "svix-id": msgId,
        "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
        "svix-signature": signature,
      },
      data: payload,
    });

    expect(response.status(), await response.text()).toBe(200);
    const json = (await response.json()) as {
      data?: { processed?: boolean; duplicate?: boolean; eventType?: string };
    };

    expect(json.data?.processed).toBe(true);
    expect(json.data?.eventType).toBe("email.delivered");
    expect(typeof json.data?.duplicate).toBe("boolean");
  });

  test("marks second delivery of same svix-id as duplicate", async ({ request, baseURL }) => {
    const webhookSecret = env("E2E_WEBHOOK_SECRET");
    const resendEmailId = env("E2E_RESEND_EMAIL_ID") ?? "email_test_duplicate";

    test.skip(
      !webhookSecret,
      "Set E2E_WEBHOOK_SECRET (must match app RESEND_WEBHOOK_SECRET) to run webhook E2E."
    );

    const wh = new Webhook(webhookSecret ?? "");
    const msgId = `dup_${Date.now()}`;
    const timestamp = new Date();
    const payload = JSON.stringify({
      type: "email.delivered",
      created_at: timestamp.toISOString(),
      data: {
        email_id: resendEmailId,
        to: ["delivered@resend.dev"],
      },
    });
    const signature = wh.sign(msgId, timestamp, payload);

    const headers = {
      "content-type": "application/json",
      "svix-id": msgId,
      "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
      "svix-signature": signature,
    };

    const first = await request.post(`${baseURL}/api/webhooks/resend`, {
      headers,
      data: payload,
    });
    expect(first.status(), await first.text()).toBe(200);
    const firstJson = (await first.json()) as {
      data?: { duplicate?: boolean; processed?: boolean };
    };
    expect(firstJson.data?.processed).toBe(true);
    expect(firstJson.data?.duplicate).toBe(false);

    const second = await request.post(`${baseURL}/api/webhooks/resend`, {
      headers,
      data: payload,
    });
    expect(second.status(), await second.text()).toBe(200);
    const secondJson = (await second.json()) as {
      data?: { duplicate?: boolean; processed?: boolean };
    };
    expect(secondJson.data?.processed).toBe(true);
    expect(secondJson.data?.duplicate).toBe(true);
  });
});

import "./load-env";
import { expect, test } from "@playwright/test";

function requiredEnv(name: string): string | null {
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

test.describe("resend e2e", () => {
  test("sends email using Resend test-mode addresses", async ({ request }) => {
    const apiKey = requiredEnv("RESEND_E2E_API_KEY");
    const from = requiredEnv("RESEND_E2E_FROM");
    const to = requiredEnv("RESEND_E2E_TO") ?? "delivered@resend.dev";

    test.skip(!apiKey || !from, "Set RESEND_E2E_API_KEY and RESEND_E2E_FROM to run real Resend E2E.");

    const response = await request.post("https://api.resend.com/emails", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      data: {
        from,
        to: [to],
        subject: "HogCaster E2E Smoke",
        html: "<p>E2E smoke test</p>",
      },
    });

    const body = (await response.json()) as { id?: string; message?: string };
    expect(response.ok(), body.message ?? "Resend request failed").toBeTruthy();
    expect(typeof body.id).toBe("string");
  });
});

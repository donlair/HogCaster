import { http, HttpResponse } from "msw";
import { server } from "../../../__tests__/mocks/server";
import { createResendClient } from "./client";

describe("resend client", () => {
  const client = createResendClient({ apiKey: "re_test" });

  it("validates connection via domains", async () => {
    server.use(
      http.get("https://api.resend.com/domains", () => {
        return HttpResponse.json({ data: [] });
      })
    );

    const result = await client.validateConnection({ apiKey: "re_test" });

    expect(result.ok).toBe(true);
  });

  it("sends batch with idempotency key", async () => {
    let headerValue = "";

    server.use(
      http.post("https://api.resend.com/emails/batch", ({ request }) => {
        headerValue = request.headers.get("Idempotency-Key") ?? "";
        return HttpResponse.json({ data: [{ id: "email_1" }] });
      })
    );

    const result = await client.sendBatch({
      emails: [
        {
          from: "sender@example.com",
          to: "user@example.com",
          subject: "Hello",
          html: "<p>Hi</p>"
        }
      ],
      idempotencyKey: "idem-123"
    });

    expect(result.ok).toBe(true);
    expect(headerValue).toBe("idem-123");
  });

  it("maps 429 to RATE_LIMITED", async () => {
    server.use(
      http.post("https://api.resend.com/emails/batch", () => {
        return HttpResponse.json({ message: "Too many requests" }, { status: 429, headers: { "retry-after": "2" } });
      })
    );

    const result = await client.sendBatch({
      emails: [
        {
          from: "sender@example.com",
          to: "user@example.com",
          subject: "Hello",
          html: "<p>Hi</p>"
        }
      ]
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("RATE_LIMITED");
      expect(result.error.context?.retryAfter).toBe(2);
    }
  });

  it("maps idempotency provider errors", async () => {
    server.use(
      http.post("https://api.resend.com/emails/batch", () => {
        return HttpResponse.json(
          { name: "invalid_idempotency_key", message: "Invalid key" },
          { status: 400 }
        );
      })
    );

    const result = await client.sendBatch({
      emails: [
        {
          from: "sender@example.com",
          to: "user@example.com",
          subject: "Hello",
          html: "<p>Hi</p>"
        }
      ]
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("IDEMPOTENCY_KEY_INVALID");
    }
  });
});

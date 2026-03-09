import { createAppHandler } from "../../src/routes";

describe("webhooks route", () => {
  it("does not require auth and returns processor result", async () => {
    const webhooksHandlers = {
      resend: vi.fn(async () =>
        new Response(JSON.stringify({ data: { processed: true, duplicate: false } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      )
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      webhooksHandlers
    });

    const response = await app(
      new Request("http://localhost/api/webhooks/resend", {
        method: "POST",
        body: JSON.stringify({ hello: "world" })
      })
    );

    expect(response.status).toBe(200);
    expect(webhooksHandlers.resend).toHaveBeenCalledTimes(1);
  });

  it("maps signature failures to 401 in handler", async () => {
    const { createWebhooksHandlers } = await import("../../src/endpoints/public/webhooks");

    const handlers = createWebhooksHandlers({
      processor: {
        process: async () => ({
          ok: false as const,
          error: { code: "INVALID_SIGNATURE", message: "bad sig" }
        })
      }
    });

    const response = await handlers.resend(
      new Request("http://localhost/api/webhooks/resend", {
        method: "POST",
        body: "{}"
      })
    );

    expect(response.status).toBe(401);
    const payload = await response.json();
    expect(payload.code).toBe("INVALID_SIGNATURE");
  });
});

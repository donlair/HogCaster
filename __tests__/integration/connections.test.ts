import { createAppHandler } from "../../src/routes";

function buildConnectionHandlers() {
  return {
    status: vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: {
            posthog: { connected: true, instanceUrl: "https://us.posthog.com", projectId: "123" },
            resend: { connected: true, fromEmail: "from@example.com", fromName: "Team" }
          }
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ),
    upsertPosthog: vi.fn(async () => new Response(JSON.stringify({ data: { connected: true } }), { status: 200 })),
    deletePosthog: vi.fn(async () => new Response(null, { status: 204 })),
    upsertResend: vi.fn(async () => new Response(JSON.stringify({ data: { connected: true } }), { status: 200 })),
    deleteResend: vi.fn(async () => new Response(null, { status: 204 }))
  };
}

describe("connection routes", () => {
  it("requires auth for status endpoint", async () => {
    const handlers = buildConnectionHandlers();
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      connectionHandlers: handlers,
      authorizeToken: async () => false
    });

    const response = await app(new Request("http://localhost/api/connections"));

    expect(response.status).toBe(401);
    expect(handlers.status).not.toHaveBeenCalled();
  });

  it("returns unified status when authorized", async () => {
    const handlers = buildConnectionHandlers();
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      connectionHandlers: handlers,
      authorizeToken: async () => true
    });

    const response = await app(
      new Request("http://localhost/api/connections", {
        headers: { authorization: "Bearer token-1" }
      })
    );

    expect(response.status).toBe(200);
    expect(handlers.status).toHaveBeenCalledTimes(1);

    const payload = await response.json();
    expect(payload.data.posthog.connected).toBe(true);
    expect(payload.data.resend.connected).toBe(true);
  });

  it("routes posthog/resend create and delete", async () => {
    const handlers = buildConnectionHandlers();
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      connectionHandlers: handlers,
      authorizeToken: async () => true,
      csrfProtectedPath: () => false
    });

    const posthogCreate = await app(
      new Request("http://localhost/api/connections/posthog", {
        method: "POST",
        headers: {
          authorization: "Bearer token-1",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          instanceUrl: "https://us.posthog.com",
          apiKey: "k1",
          projectApiKey: "k2",
          projectId: "123"
        })
      })
    );

    const resendDelete = await app(
      new Request("http://localhost/api/connections/resend", {
        method: "DELETE",
        headers: { authorization: "Bearer token-1" }
      })
    );

    expect(posthogCreate.status).toBe(200);
    expect(resendDelete.status).toBe(204);
    expect(handlers.upsertPosthog).toHaveBeenCalledTimes(1);
    expect(handlers.deleteResend).toHaveBeenCalledTimes(1);
  });
});

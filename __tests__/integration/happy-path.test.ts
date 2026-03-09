import { createAppHandler } from "../../src/routes";

describe("happy path integration", () => {
  it("covers signup -> connect -> create broadcast -> send -> webhook", async () => {
    const authHandlers = {
      signup: vi.fn(async () => new Response(JSON.stringify({ data: { userId: "u1" } }), { status: 201 })),
      login: vi.fn(async () => new Response(JSON.stringify({ data: { accessToken: "t1" } }), { status: 200 })),
      logout: vi.fn(async () => new Response(null, { status: 204 })),
      resetPassword: vi.fn(async () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }))
    };

    const connectionHandlers = {
      status: vi.fn(async () => new Response(JSON.stringify({ data: { posthog: { connected: true }, resend: { connected: true } } }), { status: 200 })),
      upsertPosthog: vi.fn(async () => new Response(JSON.stringify({ data: { connected: true } }), { status: 200 })),
      deletePosthog: vi.fn(async () => new Response(null, { status: 204 })),
      upsertResend: vi.fn(async () => new Response(JSON.stringify({ data: { connected: true } }), { status: 200 })),
      deleteResend: vi.fn(async () => new Response(null, { status: 204 }))
    };

    const broadcastHandlers = {
      list: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
      get: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id } }), { status: 200 })),
      create: vi.fn(async () => new Response(JSON.stringify({ data: { id: "b1", status: "draft" } }), { status: 201 })),
      update: vi.fn(async () => new Response(JSON.stringify({ data: { id: "b1" } }), { status: 200 })),
      remove: vi.fn(async () => new Response(null, { status: 204 })),
      preview: vi.fn(async () => new Response(JSON.stringify({ data: { html: "<p>preview</p>" } }), { status: 200 })),
      stats: vi.fn(async () => new Response(JSON.stringify({ data: { sent: 0 } }), { status: 200 })),
      send: vi.fn(async () => new Response(JSON.stringify({ data: { id: "b1", status: "sending" } }), { status: 202 })),
      preflight: vi.fn(async () => new Response(JSON.stringify({ data: { passed: true } }), { status: 200 })),
      resetToDraft: vi.fn(async () => new Response(JSON.stringify({ data: { id: "b1", status: "draft" } }), { status: 200 }))
    };

    const webhooksHandlers = {
      resend: vi.fn(async () => new Response(JSON.stringify({ data: { processed: true, duplicate: false } }), { status: 200 }))
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      authHandlers,
      connectionHandlers,
      broadcastHandlers,
      webhooksHandlers,
      authorizeToken: async () => true,
      csrfProtectedPath: () => false
    });

    const signup = await app(new Request("http://localhost/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "admin@example.com", password: "__happy_path_fixture_password__" })
    }));
    expect(signup.status).toBe(201);

    const posthog = await app(new Request("http://localhost/api/connections/posthog", {
      method: "POST",
      headers: { authorization: "Bearer t1", "content-type": "application/json" },
      body: JSON.stringify({ instanceUrl: "https://us.posthog.com", apiKey: "phx", projectApiKey: "phc", projectId: "1" })
    }));
    const resend = await app(new Request("http://localhost/api/connections/resend", {
      method: "POST",
      headers: { authorization: "Bearer t1", "content-type": "application/json" },
      body: JSON.stringify({ apiKey: "re_1", fromEmail: "noreply@example.com" })
    }));

    expect(posthog.status).toBe(200);
    expect(resend.status).toBe(200);

    const createBroadcast = await app(new Request("http://localhost/api/broadcasts", {
      method: "POST",
      headers: { authorization: "Bearer t1", "content-type": "application/json" },
      body: JSON.stringify({
        name: "Weekly",
        subject: "Hello",
        bodyMarkdown: "Hi {{first_name}}",
        cohortId: "c1"
      })
    }));
    expect(createBroadcast.status).toBe(201);

    const send = await app(new Request("http://localhost/api/broadcasts/b1/send", {
      method: "POST",
      headers: { authorization: "Bearer t1" }
    }));
    expect(send.status).toBe(202);

    const webhook = await app(new Request("http://localhost/api/webhooks/resend", {
      method: "POST",
      body: JSON.stringify({ type: "email.delivered" })
    }));
    expect(webhook.status).toBe(200);

    expect(authHandlers.signup).toHaveBeenCalledTimes(1);
    expect(connectionHandlers.upsertPosthog).toHaveBeenCalledTimes(1);
    expect(connectionHandlers.upsertResend).toHaveBeenCalledTimes(1);
    expect(broadcastHandlers.create).toHaveBeenCalledTimes(1);
    expect(broadcastHandlers.send).toHaveBeenCalledWith(expect.any(Request), "b1");
    expect(webhooksHandlers.resend).toHaveBeenCalledTimes(1);
  });
});

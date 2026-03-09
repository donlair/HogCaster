import { createAuthHandlers } from "../../src/endpoints/public/auth";
import { createBroadcastHandlers } from "../../src/endpoints/private/broadcasts";
import { createAppHandler } from "../../src/routes";

describe("validation and error shape", () => {
  it("returns 422 for invalid auth signup payload", async () => {
    const handlers = createAuthHandlers({
      db: {
        auth: { admin: { createUser: vi.fn(), deleteUser: vi.fn() } },
        from: vi.fn()
      } as never,
      authClient: { auth: { signInWithPassword: vi.fn(), signOut: vi.fn(), resetPasswordForEmail: vi.fn() } } as never
    });

    const response = await handlers.signup(
      new Request("http://localhost/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "__invalid_fixture_password__" })
      })
    );

    expect(response.status).toBe(422);
    const payload = await response.json();
    expect(payload.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns 422 for invalid broadcast payload", async () => {
    const handlers = createBroadcastHandlers({
      manager: {
        create: vi.fn(),
        list: vi.fn(),
        get: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
        estimateRecipientCount: vi.fn(),
        getProgress: vi.fn(),
        markSending: vi.fn()
      } as never
    });

    const response = await handlers.create(
      new Request("http://localhost/api/broadcasts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "", subject: "" })
      })
    );

    expect(response.status).toBe(422);
    const payload = await response.json();
    expect(payload.error.code).toBe("VALIDATION_ERROR");
  });

  it("wraps unexpected exceptions with INTERNAL_ERROR", async () => {
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      pageHandlers: {
        login: () => {
          throw new Error("boom");
        },
        signup: () => new Response("ok"),
        setup: () => new Response("ok"),
        settings: () => new Response("ok"),
        broadcasts: () => new Response("ok"),
        broadcastNew: () => new Response("ok"),
        broadcastDetail: () => new Response("ok"),
        broadcastEdit: () => new Response("ok"),
        subscriptions: () => new Response("ok")
      }
    });

    const response = await app(new Request("http://localhost/login"));

    expect(response.status).toBe(500);
    const payload = await response.json();
    expect(payload.error.code).toBe("INTERNAL_ERROR");
  });
});

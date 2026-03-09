import { createAppHandler } from "../../src/routes";

describe("security middleware", () => {
  it("enforces CSRF on protected mutation routes", async () => {
    const handler = createAppHandler({
      appUrl: "https://app.example.com",
      csrfProtectedPath: (path) => path.startsWith("/api/")
    });

    const blocked = await handler(
      new Request("http://localhost/api/anything", {
        method: "POST"
      })
    );

    expect(blocked.status).toBe(403);

    // Get a properly signed CSRF cookie from a GET request
    const getResponse = await handler(new Request("http://localhost/api/anything"));
    const setCookie = getResponse.headers.get("set-cookie") ?? "";
    const cookieMatch = setCookie.match(/csrf_token=([^;]+)/);
    const cookieValue = decodeURIComponent(cookieMatch?.[1] ?? "");
    const token = cookieValue.split(".")[0];

    const allowed = await handler(
      new Request("http://localhost/api/anything", {
        method: "POST",
        headers: {
          cookie: `csrf_token=${encodeURIComponent(cookieValue)}`,
          "x-csrf-token": token
        }
      })
    );

    expect(allowed.status).toBe(404);
  });

  it("returns 429 when rate limit is exceeded", async () => {
    const handler = createAppHandler({
      appUrl: "https://app.example.com",
      csrfProtectedPath: () => false,
      rateLimitRule: () => ({ name: "test", limit: 1, windowMs: 60_000 })
    });

    const first = await handler(
      new Request("http://localhost/api/health", {
        headers: { "x-forwarded-for": "1.2.3.4" }
      })
    );
    const second = await handler(
      new Request("http://localhost/api/health", {
        headers: { "x-forwarded-for": "1.2.3.4" }
      })
    );

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
  });
});

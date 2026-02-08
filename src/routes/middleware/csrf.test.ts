import { createCsrfMiddleware } from "@/routes/middleware/csrf";

const CSRF_SECRET = "test-csrf-secret";
const next = async () => new Response("OK", { status: 200 });

async function getSignedCookie(middleware: ReturnType<typeof createCsrfMiddleware>): Promise<{
  token: string;
  cookieValue: string;
}> {
  const request = new Request("http://localhost/api/health");
  const response = await middleware(request, next);
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/csrf_token=([^;]+)/);
  const cookieValue = decodeURIComponent(match?.[1] ?? "");
  const token = cookieValue.split(".")[0];
  return { token, cookieValue };
}

describe("csrfMiddleware", () => {
  it("rejects POST to protected path without CSRF token", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const request = new Request("http://localhost/api/broadcasts", {
      method: "POST",
      headers: { cookie: "" }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(403);
  });

  it("rejects POST when header and cookie tokens don't match", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const { cookieValue } = await getSignedCookie(middleware);

    const request = new Request("http://localhost/api/broadcasts", {
      method: "POST",
      headers: {
        cookie: `csrf_token=${encodeURIComponent(cookieValue)}`,
        "x-csrf-token": "wrong-token"
      }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(403);
  });

  it("rejects POST with unsigned (forged) cookie", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });

    const request = new Request("http://localhost/api/broadcasts", {
      method: "POST",
      headers: {
        cookie: "csrf_token=forged-token.bad-signature",
        "x-csrf-token": "forged-token"
      }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(403);
  });

  it("allows POST when CSRF cookie is properly signed and header matches", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const { token, cookieValue } = await getSignedCookie(middleware);

    const request = new Request("http://localhost/api/broadcasts", {
      method: "POST",
      headers: {
        cookie: `csrf_token=${encodeURIComponent(cookieValue)}`,
        "x-csrf-token": token
      }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(200);
  });

  it("allows GET requests without CSRF token", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const request = new Request("http://localhost/api/broadcasts");

    const response = await middleware(request, next);

    expect(response.status).toBe(200);
  });

  it("allows HEAD requests without CSRF token", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const request = new Request("http://localhost/api/broadcasts", {
      method: "HEAD"
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(200);
  });

  it("sets a signed CSRF cookie on first request if none exists", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET });
    const request = new Request("http://localhost/api/health");

    const response = await middleware(request, next);

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("csrf_token=");
    expect(setCookie).toContain("HttpOnly");
    const decoded = decodeURIComponent(setCookie.match(/csrf_token=([^;]+)/)?.[1] ?? "");
    expect(decoded).toContain(".");
  });

  it("includes Secure flag in production", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET, nodeEnv: "production" });
    const request = new Request("http://localhost/api/health");

    const response = await middleware(request, next);

    expect(response.headers.get("set-cookie")).toContain("Secure");
  });

  it("omits Secure flag in development", async () => {
    const middleware = createCsrfMiddleware({ csrfSecret: CSRF_SECRET, nodeEnv: "development" });
    const request = new Request("http://localhost/api/health");

    const response = await middleware(request, next);

    expect(response.headers.get("set-cookie")).not.toContain("Secure");
  });
});

import { createCorsMiddleware } from "@/routes/middleware/cors";

const APP_URL = "http://localhost:3000";
const next = async () => new Response("OK", { status: 200 });

describe("corsMiddleware", () => {
  it("returns 204 with CORS headers and max-age for OPTIONS preflight", async () => {
    const middleware = createCorsMiddleware(APP_URL);
    const request = new Request("http://localhost:3000/api/broadcasts", {
      method: "OPTIONS",
      headers: { origin: APP_URL }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_URL);
    expect(response.headers.get("access-control-allow-methods")).toContain("GET");
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("access-control-max-age")).toBe("86400");
  });

  it("passes through non-OPTIONS requests with CORS headers and expose-headers", async () => {
    const middleware = createCorsMiddleware(APP_URL);
    const request = new Request("http://localhost:3000/api/broadcasts", {
      headers: { origin: APP_URL }
    });

    const response = await middleware(request, next);

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP_URL);
    expect(response.headers.get("access-control-expose-headers")).toContain("RateLimit-Limit");
    expect(response.headers.get("access-control-expose-headers")).toContain("Retry-After");
  });

  it("does not set any CORS headers for mismatched origins", async () => {
    const middleware = createCorsMiddleware(APP_URL);
    const request = new Request("http://localhost:3000/api/broadcasts", {
      headers: { origin: "http://evil.com" }
    });

    const response = await middleware(request, next);

    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("access-control-allow-methods")).toBeNull();
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });
});

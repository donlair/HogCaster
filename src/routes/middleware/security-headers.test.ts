import { securityHeadersMiddleware } from "@/routes/middleware/security-headers";

describe("securityHeadersMiddleware", () => {
  const next = async () => new Response("OK", { status: 200 });

  it("adds all security headers to the response", async () => {
    const request = new Request("http://localhost/");
    const response = await securityHeadersMiddleware(request, next);

    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("base-uri 'self'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains"
    );
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
  });

  it("preserves the original response status", async () => {
    const next = async () => new Response(null, { status: 204 });
    const request = new Request("http://localhost/");
    const response = await securityHeadersMiddleware(request, next);

    expect(response.status).toBe(204);
  });
});

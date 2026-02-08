import { createAuthMiddleware } from "@/routes/middleware/auth";
import type { TokenValidator } from "@/routes/middleware/auth";

const OK_RESPONSE = new Response("OK", { status: 200 });

function makeRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/broadcasts", { headers });
}

describe("authMiddleware", () => {
  const alwaysValid: TokenValidator = async () => true;
  const alwaysInvalid: TokenValidator = async () => false;
  const next = async () => OK_RESPONSE;

  it("returns 401 when no token is provided", async () => {
    const middleware = createAuthMiddleware(alwaysValid);
    const response = await middleware(makeRequest(), next);

    expect(response.status).toBe(401);
  });

  it("returns 401 when token is invalid", async () => {
    const middleware = createAuthMiddleware(alwaysInvalid);
    const response = await middleware(
      makeRequest({ authorization: "Bearer bad-token" }),
      next
    );

    expect(response.status).toBe(401);
  });

  it("calls next when token is valid", async () => {
    const middleware = createAuthMiddleware(alwaysValid);
    const response = await middleware(
      makeRequest({ authorization: "Bearer good-token" }),
      next
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("OK");
  });

  it("extracts token from cookie when no auth header", async () => {
    const middleware = createAuthMiddleware(alwaysValid);
    const response = await middleware(
      makeRequest({ cookie: "sb-access-token=cookie-token" }),
      next
    );

    expect(response.status).toBe(200);
  });
});

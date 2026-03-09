import { createPublicEndpoints } from "../../src/endpoints/public";
import { createAppHandler } from "../../src/routes";

function makePublicEndpoints(connectionsConfigured: boolean) {
  const real = createPublicEndpoints();
  return {
    ...real,
    checkConnectionsConfigured: async () => connectionsConfigured,
  };
}

describe("pages", () => {
  it("serves public pages without auth", async () => {
    const app = createAppHandler({ appUrl: "https://app.example.com" });

    const login = await app(new Request("http://localhost/login"));
    const signup = await app(new Request("http://localhost/signup"));

    expect(login.status).toBe(200);
    expect(signup.status).toBe(200);
    expect(login.headers.get("content-type")).toContain("text/html");
  });

  it("redirects protected pages to /login when unauthenticated", async () => {
    const app = createAppHandler({ appUrl: "https://app.example.com" });

    const broadcasts = await app(new Request("http://localhost/broadcasts"));
    const subscriptions = await app(new Request("http://localhost/subscriptions"));
    const setup = await app(new Request("http://localhost/setup"));
    const settings = await app(new Request("http://localhost/settings"));

    expect(broadcasts.status).toBe(302);
    expect(broadcasts.headers.get("location")).toBe("/login");
    expect(subscriptions.status).toBe(302);
    expect(setup.status).toBe(302);
    expect(settings.status).toBe(302);
  });

  it("serves protected pages when authenticated and connections configured", async () => {
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      authorizeToken: async () => true,
      publicEndpoints: makePublicEndpoints(true),
    });

    const broadcasts = await app(
      new Request("http://localhost/broadcasts", {
        headers: { cookie: "sb-access-token=valid-token" },
      })
    );
    const subscriptions = await app(
      new Request("http://localhost/subscriptions", {
        headers: { cookie: "sb-access-token=valid-token" },
      })
    );

    expect(broadcasts.status).toBe(200);
    expect(subscriptions.status).toBe(200);
    expect(broadcasts.headers.get("content-type")).toContain("text/html");
  });

  it("redirects to /setup when authenticated but connections not configured", async () => {
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      authorizeToken: async () => true,
      publicEndpoints: makePublicEndpoints(false),
    });

    const broadcasts = await app(
      new Request("http://localhost/broadcasts", {
        headers: { cookie: "sb-access-token=valid-token" },
      })
    );
    const settings = await app(
      new Request("http://localhost/settings", {
        headers: { cookie: "sb-access-token=valid-token" },
      })
    );

    expect(broadcasts.status).toBe(302);
    expect(broadcasts.headers.get("location")).toBe("/setup");
    expect(settings.status).toBe(302);
    expect(settings.headers.get("location")).toBe("/setup");
  });

  it("serves /setup when authenticated even without connections configured", async () => {
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      authorizeToken: async () => true,
      publicEndpoints: makePublicEndpoints(false),
    });

    const setup = await app(
      new Request("http://localhost/setup", {
        headers: { cookie: "sb-access-token=valid-token" },
      })
    );

    expect(setup.status).toBe(200);
    expect(setup.headers.get("content-type")).toContain("text/html");
  });

  it("returns partial html for HTMX requests", async () => {
    const app = createAppHandler({ appUrl: "https://app.example.com" });

    const response = await app(
      new Request("http://localhost/login", {
        headers: { "HX-Request": "true" }
      })
    );

    const body = await response.text();
    expect(body).toContain("<h1>Login</h1>");
    expect(body).not.toContain("<!doctype html>");
  });
});

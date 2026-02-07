import { createAppHandler } from "@/routes";

describe("pages", () => {
  it("serves key pages", async () => {
    const app = createAppHandler({ appUrl: "https://app.example.com" });

    const login = await app(new Request("http://localhost/login"));
    const broadcasts = await app(new Request("http://localhost/broadcasts"));
    const subscriptions = await app(new Request("http://localhost/subscriptions"));

    expect(login.status).toBe(200);
    expect(broadcasts.status).toBe(200);
    expect(subscriptions.status).toBe(200);

    expect(login.headers.get("content-type")).toContain("text/html");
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

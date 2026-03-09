import { createAppHandler } from "../../src/routes";

describe("GET /api/health", () => {
  it("returns healthy payload", async () => {
    const handler = createAppHandler({ appUrl: "https://app.example.com" });

    const response = await handler(new Request("http://localhost/api/health"));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const payload = await response.json();
    expect(payload.status).toBe("healthy");
    expect(typeof payload.version).toBe("string");
    expect(typeof payload.timestamp).toBe("string");
    expect(Number.isNaN(Date.parse(payload.timestamp))).toBe(false);
  });

  it("sets CORS headers for allowed origin", async () => {
    const handler = createAppHandler({ appUrl: "https://app.example.com" });

    const request = new Request("http://localhost/api/health", {
      headers: {
        origin: "https://app.example.com"
      }
    });

    const response = await handler(request);

    expect(response.headers.get("access-control-allow-origin")).toBe("https://app.example.com");
  });
});

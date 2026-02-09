import {
  createPostHogCaptureHttp,
  createPostHogHttp,
  resolveCaptureBaseUrl
} from "./http";

describe("posthog http client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("normalizes base URL and returns parsed JSON", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));

    const http = createPostHogHttp({
      instanceUrl: "https://us.posthog.com/",
      apiKey: "phx_test",
      projectApiKey: "phc_test",
      projectId: "123"
    });

    const result = await http.getJson<{ results: unknown[] }>("/api/projects/123/cohorts");

    expect(result.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith("https://us.posthog.com/api/projects/123/cohorts", {
      headers: {
        Authorization: "Bearer phx_test",
        "Content-Type": "application/json"
      }
    });
  });

  it("maps non-2xx responses to POSTHOG_HTTP_ERROR", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("nope", { status: 403 }));

    const http = createPostHogHttp({
      instanceUrl: "https://us.posthog.com",
      apiKey: "phx_test",
      projectApiKey: "phc_test",
      projectId: "123"
    });

    const result = await http.getJson<{ ok: true }>("/api/projects/123/cohorts");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("POSTHOG_HTTP_ERROR");
      expect(result.error.context?.status).toBe(403);
      expect(result.error.context?.path).toBe("/api/projects/123/cohorts");
    }
  });

  it("maps thrown fetch errors to NETWORK_ERROR", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("boom"));

    const http = createPostHogHttp({
      instanceUrl: "https://us.posthog.com",
      apiKey: "phx_test",
      projectApiKey: "phc_test",
      projectId: "123"
    });

    const result = await http.getJson<{ ok: true }>("/api/projects/123/cohorts");

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NETWORK_ERROR");
      expect(result.error.context?.path).toBe("/api/projects/123/cohorts");
    }
  });

  it("resolves dedicated ingest host for US/EU cloud", () => {
    expect(resolveCaptureBaseUrl("https://us.posthog.com")).toBe("https://us.i.posthog.com");
    expect(resolveCaptureBaseUrl("https://eu.posthog.com")).toBe("https://eu.i.posthog.com");
  });

  it("falls back to instance URL for unknown hosts", () => {
    expect(resolveCaptureBaseUrl("https://analytics.example.com")).toBe("https://analytics.example.com");
  });

  it("uses project API key for capture requests", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ status: 1 }), { status: 200 }));

    const captureHttp = createPostHogCaptureHttp({
      instanceUrl: "https://us.posthog.com",
      apiKey: "phx_read",
      projectApiKey: "phc_write",
      projectId: "123"
    });

    const result = await captureHttp.postJson("/capture", {
      event: "email_sent",
      distinct_id: "u1"
    });

    expect(result.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith("https://us.i.posthog.com/capture", {
      method: "POST",
      headers: {
        Authorization: "Bearer phc_write",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        event: "email_sent",
        distinct_id: "u1"
      })
    });
  });
});

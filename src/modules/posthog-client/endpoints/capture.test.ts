import { createCaptureEndpoints } from "./capture";

describe("posthog capture endpoints", () => {
  it("captures a single event", async () => {
    const captureHttp = {
      postJson: vi.fn(async () => ({ ok: true as const, value: { ok: true as const } }))
    };
    const endpoints = createCaptureEndpoints({ captureHttp: captureHttp as never });

    const result = await endpoints.capture({
      event: "email_sent",
      distinctId: "u1",
      properties: { email: "a@example.com" },
      timestamp: "2026-02-09T00:00:00.000Z"
    });

    expect(result.ok).toBe(true);
    expect(captureHttp.postJson).toHaveBeenCalledWith("/capture", {
      event: "email_sent",
      distinct_id: "u1",
      properties: { email: "a@example.com" },
      timestamp: "2026-02-09T00:00:00.000Z"
    });
  });

  it("captures a batch of events", async () => {
    const captureHttp = {
      postJson: vi.fn(async () => ({ ok: true as const, value: { ok: true as const } }))
    };
    const endpoints = createCaptureEndpoints({ captureHttp: captureHttp as never });

    const result = await endpoints.captureBatch({
      events: [
        { event: "email_sent", distinctId: "u1" },
        { event: "email_sent", distinctId: "u2" }
      ]
    });

    expect(result.ok).toBe(true);
    expect(captureHttp.postJson).toHaveBeenCalledWith("/batch", {
      batch: [
        { event: "email_sent", distinct_id: "u1" },
        { event: "email_sent", distinct_id: "u2" }
      ]
    });
  });

  it("validates required fields and batch limits", async () => {
    const captureHttp = {
      postJson: vi.fn(async () => ({ ok: true as const, value: { ok: true as const } }))
    };
    const endpoints = createCaptureEndpoints({ captureHttp: captureHttp as never });

    const badEvent = await endpoints.capture({ event: "", distinctId: "u1" });
    expect(badEvent.ok).toBe(false);

    const badDistinct = await endpoints.capture({ event: "email_sent", distinctId: "" });
    expect(badDistinct.ok).toBe(false);

    const emptyBatch = await endpoints.captureBatch({ events: [] });
    expect(emptyBatch.ok).toBe(false);

    const largeBatch = await endpoints.captureBatch({
      events: Array.from({ length: 1001 }, (_, index) => ({
        event: "email_sent",
        distinctId: `u-${index}`
      }))
    });
    expect(largeBatch.ok).toBe(false);
  });

  it("propagates transport errors", async () => {
    const captureHttp = {
      postJson: vi.fn(async () => ({
        ok: false as const,
        error: { code: "POSTHOG_HTTP_ERROR", message: "fail", context: { status: 500 } }
      }))
    };
    const endpoints = createCaptureEndpoints({ captureHttp: captureHttp as never });

    const result = await endpoints.capture({ event: "email_sent", distinctId: "u1" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("POSTHOG_HTTP_ERROR");
    }
  });
});

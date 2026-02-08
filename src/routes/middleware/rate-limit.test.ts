import {
  InMemoryRateLimitStore,
  UpstashRateLimitStore
} from "@/routes/middleware/rate-limit";

describe("UpstashRateLimitStore", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("consumes tokens using upstash pipeline responses", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { result: 2 },
          { result: 25_000 },
          { result: 1 }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const store = new UpstashRateLimitStore(
      "https://example.upstash.io",
      "token_123"
    );

    const before = Date.now();
    const result = await store.consume("send:1.2.3.4", 5, 60_000);
    const after = Date.now();

    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(3);
    expect(result.resetAt).toBeGreaterThanOrEqual(before + 24_000);
    expect(result.resetAt).toBeLessThanOrEqual(after + 26_000);
  });

  it("falls back to provided window when pttl is missing", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify([
          { result: 1 },
          { result: -1 },
          { result: 1 }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const store = new UpstashRateLimitStore(
      "https://example.upstash.io",
      "token_123"
    );

    const before = Date.now();
    const result = await store.consume("send:1.2.3.4", 1, 10_000);

    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(0);
    expect(result.resetAt).toBeGreaterThanOrEqual(before + 9_000);
  });
});

describe("InMemoryRateLimitStore", () => {
  it("blocks after exceeding limit in same window", async () => {
    const store = new InMemoryRateLimitStore();
    const key = "global:1.2.3.4";

    const first = await store.consume(key, 1, 60_000);
    const second = await store.consume(key, 1, 60_000);

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(false);
  });
});


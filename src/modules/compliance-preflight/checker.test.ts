import { T } from "@/lib/db-schema";
import { createCompliancePreflight } from "@/modules/compliance-preflight";

function createDbMock(options: {
  broadcastData: unknown;
  broadcastError?: { message: string } | null;
  resendData: unknown;
  resendError?: { message: string } | null;
}) {
  const broadcastQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn(async () => ({
      data: options.broadcastData,
      error: options.broadcastError ?? null
    }))
  };

  const resendQuery = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({
      data: options.resendData,
      error: options.resendError ?? null
    }))
  };

  return {
    from: vi.fn((table: string) => {
      if (table === T.BROADCASTS) return broadcastQuery;
      if (table === T.RESEND_CONNECTIONS) return resendQuery;
      throw new Error(`Unexpected table: ${table}`);
    })
  };
}

describe("compliance preflight", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns actionable checks when required fields are missing", async () => {
    const db = createDbMock({
      broadcastData: {
        id: "b1",
        subject: "",
        body_markdown: "",
        from_email: "",
        from_name: "",
        reply_to: null
      },
      resendData: null
    });

    const preflight = createCompliancePreflight({
      db: db as never,
      secretProvider: {
        upsertSecret: vi.fn(),
        readSecret: vi.fn()
      },
      appUrl: ""
    });

    const result = await preflight.run("b1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.passed).toBe(false);
    expect(result.value.checks.length).toBeGreaterThan(0);
    expect(result.value.checks.map((check) => check.code)).toContain("MISSING_SUBJECT");
  });

  it("passes when sender domain is verified and metadata is complete", async () => {
    const db = createDbMock({
      broadcastData: {
        id: "b1",
        subject: "Launch",
        body_markdown: "Hello",
        from_email: "Team <team@example.com>".match(/<(.+)>/)?.[1] ?? "team@example.com",
        from_name: "Team",
        reply_to: "support@example.com"
      },
      resendData: {
        api_key_secret_id: "secret_1",
        from_email: "team@example.com",
        from_name: "Team"
      }
    });

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ name: "example.com", status: "verified" }] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    ) as unknown as typeof fetch;

    const preflight = createCompliancePreflight({
      db: db as never,
      secretProvider: {
        upsertSecret: vi.fn(),
        readSecret: vi.fn(async () => ({ ok: true as const, value: "rk_test" }))
      },
      appUrl: "https://app.example.com"
    });

    const result = await preflight.run("b1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.passed).toBe(true);
    expect(result.value.checks).toEqual([]);
  });

  it("returns module error when resend domain lookup fails", async () => {
    const db = createDbMock({
      broadcastData: {
        id: "b1",
        subject: "Launch",
        body_markdown: "Hello",
        from_email: "team@example.com",
        from_name: "Team",
        reply_to: "support@example.com"
      },
      resendData: {
        api_key_secret_id: "secret_1",
        from_email: "team@example.com",
        from_name: "Team"
      }
    });

    globalThis.fetch = vi.fn(async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;

    const preflight = createCompliancePreflight({
      db: db as never,
      secretProvider: {
        upsertSecret: vi.fn(),
        readSecret: vi.fn(async () => ({ ok: true as const, value: "rk_test" }))
      },
      appUrl: "https://app.example.com"
    });

    const result = await preflight.run("b1");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("RESEND_VALIDATION_FAILED");
  });
});


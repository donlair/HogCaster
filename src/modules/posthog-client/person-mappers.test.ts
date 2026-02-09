import { extractMemberEmail, normalizeEmail, toPostHogCandidate } from "./person-mappers";

describe("posthog person mappers", () => {
  it("extracts member email when present", () => {
    expect(extractMemberEmail({ properties: { email: "user@example.com" } })).toBe("user@example.com");
  });

  it("returns null for missing or non-string email", () => {
    expect(extractMemberEmail({ properties: {} })).toBeNull();
    expect(extractMemberEmail({ properties: { email: 123 } })).toBeNull();
  });

  it("normalizes email whitespace and casing", () => {
    expect(normalizeEmail("  Foo@Example.COM ")).toBe("foo@example.com");
  });

  it("maps member to candidate using first distinct id", () => {
    const candidate = toPostHogCandidate({
      uuid: "u1",
      distinct_ids: ["d1", "d2"],
      properties: { email: "  Foo@Example.COM " },
      created_at: "2024-01-01T00:00:00.000Z",
      is_identified: true
    });

    expect(candidate).toEqual({
      email: "foo@example.com",
      posthogDistinctId: "d1"
    });
  });

  it("returns null for missing or invalid emails", () => {
    expect(
      toPostHogCandidate({
        uuid: "u1",
        distinct_ids: ["d1"],
        properties: {},
        created_at: "2024-01-01T00:00:00.000Z",
        is_identified: true
      })
    ).toBeNull();

    expect(
      toPostHogCandidate({
        uuid: "u2",
        distinct_ids: ["d2"],
        properties: { email: "not-an-email" },
        created_at: "2024-01-01T00:00:00.000Z",
        is_identified: true
      })
    ).toBeNull();
  });
});

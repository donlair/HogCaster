import { parseNextOffset, parseNextPath } from "./pagination";

describe("posthog pagination helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses offset from next URL", () => {
    const next =
      "https://us.posthog.com/api/projects/123/cohorts/abc/persons?limit=100&offset=200";

    expect(parseNextOffset(next)).toBe(200);
  });

  it("returns null offset when next is missing or has no offset", () => {
    expect(parseNextOffset(null)).toBeNull();
    expect(parseNextOffset("https://us.posthog.com/api/projects/123/cohorts?limit=100")).toBeNull();
  });

  it("returns null and warns for invalid offset URL", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(parseNextOffset("not-a-url")).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("parses path + query from next URL", () => {
    const next =
      "https://us.posthog.com/api/projects/123/cohorts/abc/persons?limit=100&offset=100";

    expect(parseNextPath(next)).toBe("/api/projects/123/cohorts/abc/persons?limit=100&offset=100");
  });

  it("returns null and warns for invalid next path URL", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(parseNextPath("not-a-url")).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

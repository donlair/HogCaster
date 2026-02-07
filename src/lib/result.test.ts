import {
  all,
  err,
  flatMap,
  fromPromise,
  getOrElse,
  getOrThrow,
  map,
  ok,
  type Result
} from "@/lib/result";

describe("result helpers", () => {
  it("creates ok and err variants", () => {
    const a = ok(123);
    const b = err("failure");

    expect(a).toEqual({ ok: true, value: 123 });
    expect(b).toEqual({ ok: false, error: "failure" });
  });

  it("maps success values", () => {
    const value = map(ok(5), (n) => n * 2);
    const failure = map(err("bad"), (n: number) => n * 2);

    expect(value).toEqual(ok(10));
    expect(failure).toEqual(err("bad"));
  });

  it("flat maps results", () => {
    const value = flatMap(ok(5), (n) => ok(n + 1));
    const failure = flatMap(err("bad"), (n: number) => ok(n + 1));

    expect(value).toEqual(ok(6));
    expect(failure).toEqual(err("bad"));
  });

  it("wraps promises", async () => {
    const success = await fromPromise(Promise.resolve("ok"), (e) => String(e));
    const failure = await fromPromise(Promise.reject(new Error("nope")), (e) => String(e));

    expect(success).toEqual(ok("ok"));
    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error).toContain("nope");
    }
  });

  it("collects all ok values", () => {
    const values: Result<number, string>[] = [ok(1), ok(2), ok(3)];
    const failures: Result<number, string>[] = [ok(1), err("boom"), ok(3)];

    expect(all(values)).toEqual(ok([1, 2, 3]));
    expect(all(failures)).toEqual(err("boom"));
  });

  it("supports getOrElse and getOrThrow", () => {
    expect(getOrElse(ok(7), 9)).toBe(7);
    expect(getOrElse(err("x"), 9)).toBe(9);
    expect(getOrThrow(ok("yes"))).toBe("yes");
    expect(() => getOrThrow(err(new Error("no")))).toThrow("no");
  });
});

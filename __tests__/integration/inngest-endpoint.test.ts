import { handleInngestRequest } from "../../src/inngest";

describe("inngest endpoint", () => {
  it("rejects unsupported methods", async () => {
    const response = await handleInngestRequest(new Request("http://localhost/api/inngest", { method: "DELETE" }));
    expect(response.status).toBe(405);
  });

  it("allows GET for introspection", async () => {
    const stub = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const response = await handleInngestRequest(
      new Request("http://localhost/api/inngest", { method: "GET" }),
      stub
    );
    expect(stub).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
  });

  it("rejects wrong path", async () => {
    const response = await handleInngestRequest(new Request("http://localhost/api/other", { method: "POST" }));
    expect(response.status).toBe(404);
  });

  it("accepts PUT and POST for serve handler", async () => {
    const stub = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const put = await handleInngestRequest(
      new Request("http://localhost/api/inngest", { method: "PUT" }),
      stub
    );
    const post = await handleInngestRequest(
      new Request("http://localhost/api/inngest", { method: "POST" }),
      stub
    );

    expect(put.status).toBe(200);
    expect(post.status).toBe(200);
    expect(stub).toHaveBeenCalledTimes(2);
  });
});

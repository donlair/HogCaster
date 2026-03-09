import { createAppHandler } from "../../src/routes";

function buildBroadcastHandlers() {
  return {
    list: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
    get: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id } }), { status: 200 })),
    create: vi.fn(async () => new Response(JSON.stringify({ data: { id: "b1" } }), { status: 201 })),
    update: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id } }), { status: 200 })),
    remove: vi.fn(async () => new Response(null, { status: 204 })),
    preview: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id, html: "<p>preview</p>" } }), { status: 200 })),
    stats: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id, sent: 1 } }), { status: 200 })),
    preflight: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id, passed: true, checks: [] } }), { status: 200 })),
    send: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id, status: "sending" } }), { status: 202 })),
    resetToDraft: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id, status: "draft" } }), { status: 200 }))
  };
}

describe("broadcast routes", () => {
  it("requires auth", async () => {
    const handlers = buildBroadcastHandlers();
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      broadcastHandlers: handlers,
      authorizeToken: async () => false
    });

    const response = await app(new Request("http://localhost/api/broadcasts"));
    expect(response.status).toBe(401);
  });

  it("routes CRUD and utility endpoints", async () => {
    const handlers = buildBroadcastHandlers();
    const app = createAppHandler({
      appUrl: "https://app.example.com",
      broadcastHandlers: handlers,
      authorizeToken: async () => true,
      csrfProtectedPath: () => false
    });

    const list = await app(new Request("http://localhost/api/broadcasts", { headers: { authorization: "Bearer x" } }));
    const create = await app(new Request("http://localhost/api/broadcasts", { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify({}) }));
    const get = await app(new Request("http://localhost/api/broadcasts/b-1", { headers: { authorization: "Bearer x" } }));
    const patch = await app(new Request("http://localhost/api/broadcasts/b-1", { method: "PATCH", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify({}) }));
    const del = await app(new Request("http://localhost/api/broadcasts/b-1", { method: "DELETE", headers: { authorization: "Bearer x" } }));
    const preview = await app(new Request("http://localhost/api/broadcasts/b-1/preview", { headers: { authorization: "Bearer x" } }));
    const stats = await app(new Request("http://localhost/api/broadcasts/b-1/stats", { headers: { authorization: "Bearer x" } }));
    const preflight = await app(new Request("http://localhost/api/broadcasts/b-1/preflight", { method: "POST", headers: { authorization: "Bearer x" } }));
    const send = await app(new Request("http://localhost/api/broadcasts/b-1/send", { method: "POST", headers: { authorization: "Bearer x" } }));

    expect(list.status).toBe(200);
    expect(create.status).toBe(201);
    expect(get.status).toBe(200);
    expect(patch.status).toBe(200);
    expect(del.status).toBe(204);
    expect(preview.status).toBe(200);
    expect(stats.status).toBe(200);
    expect(preflight.status).toBe(200);
    expect(send.status).toBe(202);

    expect(handlers.get).toHaveBeenCalledWith(expect.any(Request), "b-1");
    expect(handlers.preview).toHaveBeenCalledWith(expect.any(Request), "b-1");
    expect(handlers.stats).toHaveBeenCalledWith(expect.any(Request), "b-1");
    expect(handlers.preflight).toHaveBeenCalledWith(expect.any(Request), "b-1");
    expect(handlers.send).toHaveBeenCalledWith(expect.any(Request), "b-1");
  });
});

describe("broadcast handler send enqueue behavior", () => {
  it("returns 502 when enqueue fails", async () => {
    const { createBroadcastHandlers } = await import("../../src/endpoints/private/broadcasts");

    const handlers = createBroadcastHandlers({
      manager: {
        markSending: vi.fn(async () => ({
          ok: true as const,
          value: { id: "b-1", status: "sending" }
        })),
        revertToDraft: vi.fn(async () => ({
          ok: true as const,
          value: { id: "b-1", status: "draft" }
        }))
      } as never,
      compliancePreflight: {
        run: vi.fn(async () => ({ ok: true as const, value: { passed: true, checks: [] } }))
      },
      enqueueSendEvent: async () => {
        throw new Error("queue down");
      }
    });

    const response = await handlers.send(new Request("http://localhost"), "b-1");
    expect(response.status).toBe(502);
  });

  it("returns 422 when preflight fails before send", async () => {
    const { createBroadcastHandlers } = await import("../../src/endpoints/private/broadcasts");

    const handlers = createBroadcastHandlers({
      manager: {
        markSending: vi.fn(async () => ({
          ok: true as const,
          value: { id: "b-1", status: "sending" }
        }))
      } as never,
      compliancePreflight: {
        run: vi.fn(async () => ({
          ok: true as const,
          value: {
            passed: false,
            checks: [{ code: "MISSING_SUBJECT", message: "Broadcast subject is required." }]
          }
        }))
      }
    });

    const response = await handlers.send(new Request("http://localhost"), "b-1");
    expect(response.status).toBe(422);
  });
});

import { createAppHandler } from "../../src/routes";

describe("subscription and cohort routes", () => {
  it("routes subscriptions list and patch", async () => {
    const subscriptionHandlers = {
      list: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
      update: vi.fn(async (_req: Request, id: string) => new Response(JSON.stringify({ data: { id } }), { status: 200 }))
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      subscriptionHandlers,
      authorizeToken: async () => true,
      csrfProtectedPath: () => false
    });

    const list = await app(new Request("http://localhost/api/subscriptions", { headers: { authorization: "Bearer x" } }));
    const patch = await app(
      new Request("http://localhost/api/subscriptions/sub-1", {
        method: "PATCH",
        headers: {
          authorization: "Bearer x",
          "content-type": "application/json"
        },
        body: JSON.stringify({ status: "unsubscribed" })
      })
    );

    expect(list.status).toBe(200);
    expect(patch.status).toBe(200);
    expect(subscriptionHandlers.list).toHaveBeenCalledTimes(1);
    expect(subscriptionHandlers.update).toHaveBeenCalledWith(expect.any(Request), "sub-1");
  });

  it("routes cohort list and count", async () => {
    const cohortHandlers = {
      list: vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })),
      countDeliverable: vi.fn(async (_req: Request, id: string) =>
        new Response(JSON.stringify({ data: { cohortId: id, deliverableCount: 2 } }), { status: 200 })
      )
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      cohortHandlers,
      authorizeToken: async () => true
    });

    const list = await app(new Request("http://localhost/api/cohorts", { headers: { authorization: "Bearer x" } }));
    const count = await app(new Request("http://localhost/api/cohorts/abc/count", { headers: { authorization: "Bearer x" } }));

    expect(list.status).toBe(200);
    expect(count.status).toBe(200);
    expect(cohortHandlers.list).toHaveBeenCalledTimes(1);
    expect(cohortHandlers.countDeliverable).toHaveBeenCalledWith(expect.any(Request), "abc");
  });
});

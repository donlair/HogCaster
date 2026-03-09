import { createAppHandler } from "../../src/routes";

describe("unsubscribe routes", () => {
  it("serves unsubscribe page publicly", async () => {
    const unsubscribeHandlers = {
      getPage: vi.fn(async (_req: Request, sendId: string) =>
        new Response(`<html>${sendId}</html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      ),
      postPage: vi.fn(async () =>
        new Response("<html>ok</html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      )
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      unsubscribeHandlers
    });

    const response = await app(new Request("http://localhost/unsubscribe/s-1"));

    expect(response.status).toBe(200);
    expect(unsubscribeHandlers.getPage).toHaveBeenCalledWith(expect.any(Request), "s-1");
  });

  it("processes one-click unsubscribe post", async () => {
    const unsubscribeHandlers = {
      getPage: vi.fn(async () => new Response("", { status: 200 })),
      postPage: vi.fn(async (_req: Request, sendId: string) =>
        new Response(`<html>${sendId}</html>`, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" }
        })
      )
    };

    const app = createAppHandler({
      appUrl: "https://app.example.com",
      unsubscribeHandlers,
      csrfProtectedPath: () => false
    });

    const response = await app(
      new Request("http://localhost/unsubscribe/s-2", {
        method: "POST",
        headers: {
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
        }
      })
    );

    expect(response.status).toBe(200);
    expect(unsubscribeHandlers.postPage).toHaveBeenCalledWith(expect.any(Request), "s-2");
  });
});

interface UnsubscribeWorkflow {
  getUnsubscribePage: (sendId: string) => Promise<
    | { ok: true; value: { email: string; broadcastName: string; alreadyUnsubscribed: boolean } }
    | { ok: false; error: { code: string; message: string } }
  >;
  processUnsubscribe: (sendId: string) => Promise<
    | { ok: true; value: { email: string; broadcastName: string } }
    | { ok: false; error: { code: string; message: string } }
  >;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

function page(title: string, message: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="font-family:Arial,sans-serif;background:#f5f7fb;margin:0;padding:24px"><div style="max-width:480px;margin:0 auto;background:#fff;padding:24px;border-radius:8px"><h1 style="margin-top:0">${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${body}</div></body></html>`;
}

export function createUnsubscribeHandlers(deps: { workflow: UnsubscribeWorkflow }) {
  return {
    getPage: async (_request: Request, sendId: string): Promise<Response> => {
      const result = await deps.workflow.getUnsubscribePage(sendId);
      if (!result.ok) {
        return new Response(page("Unsubscribe", "This unsubscribe link is not valid.", ""), {
          status: 404,
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }

      if (result.value.alreadyUnsubscribed) {
        return new Response(page("Unsubscribe", "You are already unsubscribed.", ""), {
          status: 410,
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }

      const html = page(
        `Unsubscribe from ${result.value.broadcastName}`,
        `Email: ${result.value.email}`,
        `<form method="POST"><button type="submit" style="padding:10px 16px;background:#dc2626;color:#fff;border:0;border-radius:6px">Unsubscribe</button></form>`
      );

      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    },

    postPage: async (request: Request, sendId: string): Promise<Response> => {
      // Accept RFC 8058 one-click POST and browser form posts equally.
      void request.headers.get("List-Unsubscribe-Post");

      const result = await deps.workflow.processUnsubscribe(sendId);
      if (!result.ok) {
        const status = result.error.code === "SEND_NOT_FOUND" ? 404 : 400;
        return new Response(page("Unsubscribe", "Unable to process this request.", ""), {
          status,
          headers: { "content-type": "text/html; charset=utf-8" }
        });
      }

      return new Response(page("Unsubscribed", "You have been unsubscribed successfully.", ""), {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    }
  };
}

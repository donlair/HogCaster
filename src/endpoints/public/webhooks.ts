import { json } from "../../lib/http";

interface WebhookProcessor {
  process: (rawBody: string, headers: Headers) => Promise<
    | { ok: true; value: { isDuplicate: boolean; event: { id: string; type: string } } }
    | { ok: false; error: { code: string; message: string } }
  >;
}

export function createWebhooksHandlers(deps: { processor: WebhookProcessor }) {
  return {
    resend: async (request: Request): Promise<Response> => {
      const rawBody = await request.text();
      const result = await deps.processor.process(rawBody, request.headers);

      if (!result.ok) {
        const status = result.error.code === "INVALID_SIGNATURE" || result.error.code === "MISSING_SIGNATURE" ? 401 : 400;
        return json({ error: result.error.message, code: result.error.code }, { status });
      }

      return json({
        data: {
          processed: true,
          duplicate: result.value.isDuplicate,
          eventId: result.value.event.id,
          eventType: result.value.event.type
        }
      });
    }
  };
}

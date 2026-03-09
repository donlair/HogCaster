import { serve } from "inngest/next";
import { inngest } from "./client";
import { sendBatchFunction } from "./functions/send-batch";
import { sendBroadcastFunction } from "./functions/send-broadcast";
import { purgeExpiredDataFunction } from "./functions/purge-expired-data";

export const inngestFunctions = [sendBroadcastFunction, sendBatchFunction, purgeExpiredDataFunction];

const inngestServeHandler = serve({
  client: inngest,
  functions: inngestFunctions
});

type InngestServeHandler = (request: Request) => Promise<Response> | Response;

export async function handleInngestRequest(
  request: Request,
  serveHandler: InngestServeHandler = (incoming) => {
    switch (incoming.method) {
      case "GET":
        return inngestServeHandler.GET(incoming as never, undefined);
      case "PUT":
        return inngestServeHandler.PUT(incoming as never, undefined);
      case "POST":
        return inngestServeHandler.POST(incoming as never, undefined);
      default:
        return new Response("Method Not Allowed", { status: 405 });
    }
  }
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/api/inngest") {
    return new Response("Not Found", { status: 404 });
  }

  if (request.method !== "GET" && request.method !== "PUT" && request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  try {
    return await serveHandler(request);
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: "Inngest handler error",
        details: String(error)
      }),
      {
        status: 400,
        headers: { "content-type": "application/json; charset=utf-8" }
      }
    );
  }
}

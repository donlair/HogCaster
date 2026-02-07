import type { Middleware } from "@/lib/http";

const ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Authorization,Content-Type,HX-Request,HX-Trigger,HX-Target,HX-Current-URL";

function setCorsHeaders(headers: Headers, origin: string | null, appUrl: string | undefined): void {
  if (appUrl && origin && origin === appUrl) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  }

  headers.set("access-control-allow-methods", ALLOWED_METHODS);
  headers.set("access-control-allow-headers", ALLOWED_HEADERS);
  headers.set("access-control-allow-credentials", "true");
}

export function createCorsMiddleware(appUrl: string | undefined): Middleware {
  return async (request, next) => {
    const origin = request.headers.get("origin");

    if (request.method === "OPTIONS") {
      const headers = new Headers();
      setCorsHeaders(headers, origin, appUrl);
      return new Response(null, { status: 204, headers });
    }

    const response = await next();
    const headers = new Headers(response.headers);
    setCorsHeaders(headers, origin, appUrl);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}

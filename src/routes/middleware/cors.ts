import type { Middleware } from "../../lib/http";

const ALLOWED_METHODS = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
const ALLOWED_HEADERS = "Authorization,Content-Type,HX-Request,HX-Trigger,HX-Target,HX-Current-URL,x-csrf-token";
const EXPOSE_HEADERS = "RateLimit-Limit,RateLimit-Remaining,RateLimit-Reset,Retry-After";

function setCorsHeaders(headers: Headers, origin: string | null, appUrl: string | undefined, isPreflight: boolean): void {
  const originMatches = appUrl && origin && origin === appUrl;

  if (originMatches) {
    headers.set("access-control-allow-origin", origin);
    headers.set("vary", "Origin");
  }

  if (!originMatches) {
    return;
  }

  headers.set("access-control-allow-methods", ALLOWED_METHODS);
  headers.set("access-control-allow-headers", ALLOWED_HEADERS);
  headers.set("access-control-allow-credentials", "true");

  if (isPreflight) {
    headers.set("access-control-max-age", "86400");
  } else {
    headers.set("access-control-expose-headers", EXPOSE_HEADERS);
  }
}

export function createCorsMiddleware(appUrl: string | undefined): Middleware {
  return async (request, next) => {
    const origin = request.headers.get("origin");

    if (request.method === "OPTIONS") {
      const headers = new Headers();
      setCorsHeaders(headers, origin, appUrl, true);
      return new Response(null, { status: 204, headers });
    }

    const response = await next();
    const headers = new Headers(response.headers);
    setCorsHeaders(headers, origin, appUrl, false);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}

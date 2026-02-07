import type { Middleware } from "@/lib/http";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CSRF_COOKIE_NAME = "csrf_token";
const CSRF_HEADER_NAME = "x-csrf-token";

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }

  for (const chunk of cookieHeader.split(";")) {
    const part = chunk.trim();
    const index = part.indexOf("=");
    if (index < 0) {
      continue;
    }

    const key = part.slice(0, index).trim();
    if (key !== name) {
      continue;
    }

    return decodeURIComponent(part.slice(index + 1));
  }

  return null;
}

function upsertCsrfCookie(headers: Headers, token: string): void {
  const value = `${CSRF_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; SameSite=Lax`;
  headers.append("set-cookie", value);
}

export function createCsrfMiddleware(options?: {
  isProtectedPath?: (path: string) => boolean;
}): Middleware {
  const isProtectedPath =
    options?.isProtectedPath ??
    ((path: string) => path.startsWith("/api/") && !path.startsWith("/api/auth/") && !path.startsWith("/api/webhooks/"));

  return async (request, next) => {
    const url = new URL(request.url);
    const csrfCookie = parseCookieValue(request.headers.get("cookie"), CSRF_COOKIE_NAME);

    if (!SAFE_METHODS.has(request.method) && isProtectedPath(url.pathname)) {
      const csrfHeader = request.headers.get(CSRF_HEADER_NAME);
      if (!csrfCookie || !csrfHeader || csrfCookie !== csrfHeader) {
        return new Response("Forbidden", { status: 403 });
      }
    }

    const response = await next();
    if (csrfCookie) {
      return response;
    }

    const headers = new Headers(response.headers);
    upsertCsrfCookie(headers, crypto.randomUUID());

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}

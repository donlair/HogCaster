import type { Middleware } from "../../lib/http";
import { getEnv } from "../../lib/config";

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

async function hmacSign(secret: string, data: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacVerify(secret: string, data: string, signature: string): Promise<boolean> {
  const expected = await hmacSign(secret, data);
  if (expected.length !== signature.length) {
    return false;
  }
  let mismatch = 0;
  for (let i = 0; i < expected.length; i++) {
    mismatch |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return mismatch === 0;
}

function buildCookieValue(token: string, signature: string, isProduction: boolean): string {
  const parts = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(`${token}.${signature}`)}`,
    "Path=/",
    "SameSite=Lax",
    "HttpOnly"
  ];
  if (isProduction) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function createCsrfMiddleware(options?: {
  isProtectedPath?: (path: string) => boolean;
  csrfSecret?: string;
  nodeEnv?: string;
}): Middleware {
  const env = getEnv();
  const isProtectedPath =
    options?.isProtectedPath ??
    ((path: string) => path.startsWith("/api/") && !path.startsWith("/api/auth/") && !path.startsWith("/api/webhooks/") && !path.startsWith("/api/inngest"));
  const csrfSecret = options?.csrfSecret ?? env.CSRF_SECRET;
  const isProduction = (options?.nodeEnv ?? env.NODE_ENV) === "production";

  return async (request, next) => {
    const url = new URL(request.url);
    const csrfCookie = parseCookieValue(request.headers.get("cookie"), CSRF_COOKIE_NAME);

    if (!SAFE_METHODS.has(request.method) && isProtectedPath(url.pathname)) {
      const csrfHeader = request.headers.get(CSRF_HEADER_NAME);

      if (!csrfCookie || !csrfHeader) {
        return new Response("Forbidden", { status: 403 });
      }

      const dotIndex = csrfCookie.indexOf(".");
      if (dotIndex < 0) {
        return new Response("Forbidden", { status: 403 });
      }

      const cookieToken = csrfCookie.slice(0, dotIndex);
      const cookieSignature = csrfCookie.slice(dotIndex + 1);

      if (csrfHeader !== cookieToken) {
        return new Response("Forbidden", { status: 403 });
      }

      const valid = await hmacVerify(csrfSecret, cookieToken, cookieSignature);
      if (!valid) {
        return new Response("Forbidden", { status: 403 });
      }
    }

    const response = await next();
    if (csrfCookie) {
      return response;
    }

    const token = crypto.randomUUID();
    const signature = await hmacSign(csrfSecret, token);
    const headers = new Headers(response.headers);
    headers.append("set-cookie", buildCookieValue(token, signature, isProduction));

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}

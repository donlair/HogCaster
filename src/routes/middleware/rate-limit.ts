import type { Middleware } from "@/lib/http";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

export interface RateLimitStore {
  consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  async consume(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = Date.now();
    const current = this.buckets.get(key);

    if (!current || current.resetAt <= now) {
      const resetAt = now + windowMs;
      this.buckets.set(key, { count: 1, resetAt });
      return { allowed: true, remaining: Math.max(limit - 1, 0), resetAt };
    }

    current.count += 1;
    const allowed = current.count <= limit;

    return {
      allowed,
      remaining: Math.max(limit - current.count, 0),
      resetAt: current.resetAt
    };
  }
}

interface Rule {
  name: string;
  limit: number;
  windowMs: number;
}

function defaultRule(request: Request): Rule {
  const url = new URL(request.url);

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/send$/.test(url.pathname)) {
    return { name: "send", limit: 5, windowMs: 60 * 60 * 1000 };
  }

  if (url.pathname === "/api/webhooks/resend") {
    return { name: "webhooks", limit: 1000, windowMs: 60 * 1000 };
  }

  return { name: "global", limit: 100, windowMs: 60 * 1000 };
}

function requestIdentity(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }

  return "unknown";
}

export function createRateLimitMiddleware(options?: {
  store?: RateLimitStore;
  ruleFor?: (request: Request) => Rule;
}): Middleware {
  const store = options?.store ?? new InMemoryRateLimitStore();
  const ruleFor = options?.ruleFor ?? defaultRule;

  return async (request, next) => {
    const rule = ruleFor(request);
    const key = `${rule.name}:${requestIdentity(request)}`;
    const result = await store.consume(key, rule.limit, rule.windowMs);

    if (!result.allowed) {
      const retryAfter = Math.max(Math.ceil((result.resetAt - Date.now()) / 1000), 1);
      return new Response("Too Many Requests", {
        status: 429,
        headers: {
          "retry-after": String(retryAfter),
          "x-ratelimit-limit": String(rule.limit),
          "x-ratelimit-remaining": String(result.remaining)
        }
      });
    }

    const response = await next();
    const headers = new Headers(response.headers);
    headers.set("x-ratelimit-limit", String(rule.limit));
    headers.set("x-ratelimit-remaining", String(result.remaining));

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  };
}

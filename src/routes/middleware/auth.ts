import type { Middleware } from "../../lib/http";
import { extractSessionToken } from "../../lib/cookies";

export type TokenValidator = (token: string) => Promise<boolean>;

export function createAuthMiddleware(validateToken: TokenValidator): Middleware {
  return async (request, next) => {
    const token = extractSessionToken(request);
    if (!token) {
      return new Response("Unauthorized", { status: 401 });
    }

    const isValid = await validateToken(token);
    if (!isValid) {
      return new Response("Unauthorized", { status: 401 });
    }

    return next();
  };
}

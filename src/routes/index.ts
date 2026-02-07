import { compose } from "@/lib/http";
import { createAuthClient } from "@/lib/auth-client";
import { createDbClient } from "@/lib/db";
import { getModules } from "@/lib/modules";
import { extractSessionToken } from "@/lib/cookies";
import { createAuthHandlers } from "@/routes/handlers/auth";
import { handleHealth } from "@/routes/handlers/health";
import { createCsrfMiddleware } from "@/routes/middleware/csrf";
import { createCorsMiddleware } from "@/routes/middleware/cors";
import {
  createRateLimitMiddleware,
  type RateLimitStore
} from "@/routes/middleware/rate-limit";
import { securityHeadersMiddleware } from "@/routes/middleware/security-headers";

interface AuthRouteHandlers {
  signup: (request: Request) => Promise<Response>;
  login: (request: Request) => Promise<Response>;
  logout: (request: Request) => Promise<Response>;
  resetPassword: (request: Request) => Promise<Response>;
}

interface ConnectionRouteHandlers {
  status: (request: Request) => Promise<Response>;
  upsertPosthog: (request: Request) => Promise<Response>;
  deletePosthog: (request: Request) => Promise<Response>;
  upsertResend: (request: Request) => Promise<Response>;
  deleteResend: (request: Request) => Promise<Response>;
}

interface SubscriptionRouteHandlers {
  list: (request: Request) => Promise<Response>;
  update: (request: Request, id: string) => Promise<Response>;
}

interface CohortRouteHandlers {
  list: (request: Request) => Promise<Response>;
  countDeliverable: (request: Request, cohortId: string) => Promise<Response>;
}

function createDefaultAuthHandlers(): AuthRouteHandlers {
  const db = createDbClient();
  const authClient = createAuthClient();
  return createAuthHandlers({ db, authClient });
}

function createDefaultConnectionHandlers(): ConnectionRouteHandlers {
  return getModules().connectionHandlers;
}

function createDefaultSubscriptionHandlers(): SubscriptionRouteHandlers {
  return getModules().subscriptionsHandlers;
}

function createDefaultCohortHandlers(): CohortRouteHandlers {
  return getModules().cohortsHandlers;
}

async function dispatch(
  request: Request,
  getAuthHandlers: () => AuthRouteHandlers,
  getConnectionHandlers: () => ConnectionRouteHandlers,
  getSubscriptionHandlers: () => SubscriptionRouteHandlers,
  getCohortHandlers: () => CohortRouteHandlers,
  authorize: (request: Request) => Promise<boolean>
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/api/health") {
    return handleHealth();
  }

  if (request.method === "POST" && url.pathname === "/api/auth/signup") {
    return getAuthHandlers().signup(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    return getAuthHandlers().login(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    return getAuthHandlers().logout(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/reset-password") {
    return getAuthHandlers().resetPassword(request);
  }

  if (
    url.pathname === "/api/connections" ||
    url.pathname.startsWith("/api/connections/") ||
    url.pathname === "/api/subscriptions" ||
    url.pathname.startsWith("/api/subscriptions/") ||
    url.pathname === "/api/cohorts" ||
    url.pathname.startsWith("/api/cohorts/")
  ) {
    const authorized = await authorize(request);
    if (!authorized) {
      return new Response("Unauthorized", { status: 401 });
    }
  }

  if (request.method === "GET" && url.pathname === "/api/connections") {
    return getConnectionHandlers().status(request);
  }

  if (request.method === "POST" && url.pathname === "/api/connections/posthog") {
    return getConnectionHandlers().upsertPosthog(request);
  }

  if (request.method === "DELETE" && url.pathname === "/api/connections/posthog") {
    return getConnectionHandlers().deletePosthog(request);
  }

  if (request.method === "POST" && url.pathname === "/api/connections/resend") {
    return getConnectionHandlers().upsertResend(request);
  }

  if (request.method === "DELETE" && url.pathname === "/api/connections/resend") {
    return getConnectionHandlers().deleteResend(request);
  }

  if (request.method === "GET" && url.pathname === "/api/subscriptions") {
    return getSubscriptionHandlers().list(request);
  }

  if (request.method === "PATCH" && url.pathname.startsWith("/api/subscriptions/")) {
    const id = url.pathname.slice("/api/subscriptions/".length);
    if (!id) {
      return new Response("Not Found", { status: 404 });
    }
    return getSubscriptionHandlers().update(request, id);
  }

  if (request.method === "GET" && url.pathname === "/api/cohorts") {
    return getCohortHandlers().list(request);
  }

  if (request.method === "GET" && /^\/api\/cohorts\/[^/]+\/count$/.test(url.pathname)) {
    const [, , , cohortId] = url.pathname.split("/");
    return getCohortHandlers().countDeliverable(request, cohortId);
  }

  if (url.pathname === "/api/inngest") {
    return new Response("Not implemented", { status: 501 });
  }

  return new Response("Not Found", { status: 404 });
}

export function createAppHandler(
  options: {
    appUrl?: string;
    authHandlers?: AuthRouteHandlers;
    connectionHandlers?: ConnectionRouteHandlers;
    subscriptionHandlers?: SubscriptionRouteHandlers;
    cohortHandlers?: CohortRouteHandlers;
    authorizeToken?: (token: string) => Promise<boolean>;
    rateLimitStore?: RateLimitStore;
    rateLimitRule?: (request: Request) => { name: string; limit: number; windowMs: number };
    csrfProtectedPath?: (path: string) => boolean;
  } = {}
): (request: Request) => Promise<Response> {
  let cachedAuthHandlers: AuthRouteHandlers | undefined = options.authHandlers;
  let cachedConnectionHandlers: ConnectionRouteHandlers | undefined = options.connectionHandlers;
  let cachedSubscriptionHandlers: SubscriptionRouteHandlers | undefined = options.subscriptionHandlers;
  let cachedCohortHandlers: CohortRouteHandlers | undefined = options.cohortHandlers;

  const getAuthHandlers = (): AuthRouteHandlers => {
    if (!cachedAuthHandlers) {
      cachedAuthHandlers = createDefaultAuthHandlers();
    }
    return cachedAuthHandlers;
  };

  const getConnectionHandlers = (): ConnectionRouteHandlers => {
    if (!cachedConnectionHandlers) {
      cachedConnectionHandlers = createDefaultConnectionHandlers();
    }
    return cachedConnectionHandlers;
  };

  const getSubscriptionHandlers = (): SubscriptionRouteHandlers => {
    if (!cachedSubscriptionHandlers) {
      cachedSubscriptionHandlers = createDefaultSubscriptionHandlers();
    }
    return cachedSubscriptionHandlers;
  };

  const getCohortHandlers = (): CohortRouteHandlers => {
    if (!cachedCohortHandlers) {
      cachedCohortHandlers = createDefaultCohortHandlers();
    }
    return cachedCohortHandlers;
  };

  const authorize = async (request: Request): Promise<boolean> => {
    const token = extractSessionToken(request);
    if (!token) {
      return false;
    }

    if (options.authorizeToken) {
      return options.authorizeToken(token);
    }

    const authClient = createAuthClient();
    const result = await authClient.auth.getUser(token);
    return Boolean(result.data.user && !result.error);
  };

  return compose(
    [
      createCorsMiddleware(options.appUrl),
      securityHeadersMiddleware,
      createRateLimitMiddleware({
        store: options.rateLimitStore,
        ruleFor: options.rateLimitRule
      }),
      createCsrfMiddleware({ isProtectedPath: options.csrfProtectedPath })
    ],
    (request) =>
      dispatch(
        request,
        getAuthHandlers,
        getConnectionHandlers,
        getSubscriptionHandlers,
        getCohortHandlers,
        authorize
      )
  );
}

export const appHandler = createAppHandler({ appUrl: process.env.APP_URL });

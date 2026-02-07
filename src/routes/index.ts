import { compose } from "@/lib/http";
import { createAuthClient } from "@/lib/auth-client";
import { createDbClient } from "@/lib/db";
import { getModules } from "@/lib/modules";
import { extractSessionToken } from "@/lib/cookies";
import { handleInngestRequest } from "@/inngest";
import { createAuthHandlers } from "@/routes/handlers/auth";
import { handleHealth } from "@/routes/handlers/health";
import { createPageHandlers } from "@/routes/handlers/pages";
import { createCsrfMiddleware } from "@/routes/middleware/csrf";
import { createCorsMiddleware } from "@/routes/middleware/cors";
import { errorHandlerMiddleware } from "@/routes/middleware/error-handler";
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

interface BroadcastRouteHandlers {
  list: (request: Request) => Promise<Response>;
  get: (request: Request, id: string) => Promise<Response>;
  create: (request: Request) => Promise<Response>;
  update: (request: Request, id: string) => Promise<Response>;
  remove: (request: Request, id: string) => Promise<Response>;
  preview: (request: Request, id: string) => Promise<Response>;
  stats: (request: Request, id: string) => Promise<Response>;
  preflight: (request: Request, id: string) => Promise<Response>;
  send: (request: Request, id: string) => Promise<Response>;
}

interface WebhooksRouteHandlers {
  resend: (request: Request) => Promise<Response>;
}

interface UnsubscribeRouteHandlers {
  getPage: (request: Request, sendId: string) => Promise<Response>;
  postPage: (request: Request, sendId: string) => Promise<Response>;
}

interface PageRouteHandlers {
  login: (request: Request) => Response;
  signup: (request: Request) => Response;
  setup: (request: Request) => Response;
  settings: (request: Request) => Response;
  broadcasts: (request: Request) => Response;
  broadcastNew: (request: Request) => Response;
  broadcastDetail: (request: Request, id: string) => Response;
  broadcastEdit: (request: Request, id: string) => Response;
  subscriptions: (request: Request) => Response;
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

function createDefaultBroadcastHandlers(): BroadcastRouteHandlers {
  return getModules().broadcastHandlers;
}

function createDefaultWebhooksHandlers(): WebhooksRouteHandlers {
  return getModules().webhooksHandlers;
}

function createDefaultUnsubscribeHandlers(): UnsubscribeRouteHandlers {
  return getModules().unsubscribeHandlers;
}

function createDefaultPageHandlers(): PageRouteHandlers {
  return createPageHandlers();
}

async function dispatch(
  request: Request,
  getAuthHandlers: () => AuthRouteHandlers,
  getConnectionHandlers: () => ConnectionRouteHandlers,
  getSubscriptionHandlers: () => SubscriptionRouteHandlers,
  getCohortHandlers: () => CohortRouteHandlers,
  getBroadcastHandlers: () => BroadcastRouteHandlers,
  getWebhooksHandlers: () => WebhooksRouteHandlers,
  getUnsubscribeHandlers: () => UnsubscribeRouteHandlers,
  getPageHandlers: () => PageRouteHandlers,
  authorize: (request: Request) => Promise<boolean>
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/api/health") {
    return handleHealth();
  }

  if (request.method === "GET" && url.pathname === "/login") {
    return getPageHandlers().login(request);
  }

  if (request.method === "GET" && url.pathname === "/signup") {
    return getPageHandlers().signup(request);
  }

  if (request.method === "GET" && url.pathname === "/setup") {
    return getPageHandlers().setup(request);
  }

  if (request.method === "GET" && url.pathname === "/settings") {
    return getPageHandlers().settings(request);
  }

  if (request.method === "GET" && url.pathname === "/broadcasts") {
    return getPageHandlers().broadcasts(request);
  }

  if (request.method === "GET" && url.pathname === "/broadcasts/new") {
    return getPageHandlers().broadcastNew(request);
  }

  if (request.method === "GET" && /^\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[2] ?? "";
    return getPageHandlers().broadcastDetail(request, id);
  }

  if (request.method === "GET" && /^\/broadcasts\/[^/]+\/edit$/.test(url.pathname)) {
    const id = url.pathname.split("/")[2] ?? "";
    return getPageHandlers().broadcastEdit(request, id);
  }

  if (request.method === "GET" && url.pathname === "/subscriptions") {
    return getPageHandlers().subscriptions(request);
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
    url.pathname.startsWith("/api/cohorts/") ||
    url.pathname === "/api/broadcasts" ||
    url.pathname.startsWith("/api/broadcasts/")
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

  if (request.method === "GET" && url.pathname === "/api/broadcasts") {
    return getBroadcastHandlers().list(request);
  }

  if (request.method === "POST" && url.pathname === "/api/broadcasts") {
    return getBroadcastHandlers().create(request);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().get(request, id);
  }

  if (request.method === "PATCH" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().update(request, id);
  }

  if (request.method === "DELETE" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().remove(request, id);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+\/preview$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().preview(request, id);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+\/stats$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().stats(request, id);
  }

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/preflight$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().preflight(request, id);
  }

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/send$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return getBroadcastHandlers().send(request, id);
  }

  if (request.method === "POST" && url.pathname === "/api/webhooks/resend") {
    return getWebhooksHandlers().resend(request);
  }

  if (request.method === "GET" && /^\/unsubscribe\/[^/]+$/.test(url.pathname)) {
    const sendId = url.pathname.split("/")[2] ?? "";
    return getUnsubscribeHandlers().getPage(request, sendId);
  }

  if (request.method === "POST" && /^\/unsubscribe\/[^/]+$/.test(url.pathname)) {
    const sendId = url.pathname.split("/")[2] ?? "";
    return getUnsubscribeHandlers().postPage(request, sendId);
  }

  if (url.pathname === "/api/inngest") {
    return handleInngestRequest(request);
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
    broadcastHandlers?: BroadcastRouteHandlers;
    webhooksHandlers?: WebhooksRouteHandlers;
    unsubscribeHandlers?: UnsubscribeRouteHandlers;
    pageHandlers?: PageRouteHandlers;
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
  let cachedBroadcastHandlers: BroadcastRouteHandlers | undefined = options.broadcastHandlers;
  let cachedWebhooksHandlers: WebhooksRouteHandlers | undefined = options.webhooksHandlers;
  let cachedUnsubscribeHandlers: UnsubscribeRouteHandlers | undefined = options.unsubscribeHandlers;
  let cachedPageHandlers: PageRouteHandlers | undefined = options.pageHandlers;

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

  const getBroadcastHandlers = (): BroadcastRouteHandlers => {
    if (!cachedBroadcastHandlers) {
      cachedBroadcastHandlers = createDefaultBroadcastHandlers();
    }
    return cachedBroadcastHandlers;
  };

  const getWebhooksHandlers = (): WebhooksRouteHandlers => {
    if (!cachedWebhooksHandlers) {
      cachedWebhooksHandlers = createDefaultWebhooksHandlers();
    }
    return cachedWebhooksHandlers;
  };

  const getUnsubscribeHandlers = (): UnsubscribeRouteHandlers => {
    if (!cachedUnsubscribeHandlers) {
      cachedUnsubscribeHandlers = createDefaultUnsubscribeHandlers();
    }
    return cachedUnsubscribeHandlers;
  };

  const getPageHandlers = (): PageRouteHandlers => {
    if (!cachedPageHandlers) {
      cachedPageHandlers = createDefaultPageHandlers();
    }
    return cachedPageHandlers;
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
      errorHandlerMiddleware,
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
        getBroadcastHandlers,
        getWebhooksHandlers,
        getUnsubscribeHandlers,
        getPageHandlers,
        authorize
      )
  );
}

export const appHandler = createAppHandler({ appUrl: process.env.APP_URL });

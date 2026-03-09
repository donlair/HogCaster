import { createAuthClient } from "../lib/auth-client";
import { getConfig } from "../lib/config";
import { extractSessionToken } from "../lib/cookies";
import { compose } from "../lib/http";
import { handleInngestRequest } from "../inngest";
import { createPrivateEndpoints, type PrivateEndpoints } from "../endpoints/private";
import { createPublicEndpoints, type PublicEndpoints } from "../endpoints/public";
import { createCorsMiddleware } from "./middleware/cors";
import { createCsrfMiddleware } from "./middleware/csrf";
import { errorHandlerMiddleware } from "./middleware/error-handler";
import {
  createRateLimitMiddleware,
  type RateLimitStore
} from "./middleware/rate-limit";
import { securityHeadersMiddleware } from "./middleware/security-headers";

interface AuthRouteHandlers {
  signup: (request: Request) => Promise<Response>;
  login: (request: Request) => Promise<Response>;
  logout: (request: Request) => Promise<Response>;
  resetPassword: (request: Request) => Promise<Response>;
}

interface ConnectionRouteHandlers {
  status: (request?: Request) => Promise<Response>;
  upsertPosthog: (request: Request) => Promise<Response>;
  deletePosthog: (request?: Request) => Promise<Response>;
  upsertResend: (request: Request) => Promise<Response>;
  deleteResend: (request?: Request) => Promise<Response>;
}

interface SubscriptionRouteHandlers {
  list: (request: Request) => Promise<Response>;
  update: (request: Request, id: string) => Promise<Response>;
}

interface CohortRouteHandlers {
  list: (request?: Request) => Promise<Response>;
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
  resetToDraft: (request: Request, id: string) => Promise<Response>;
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
  setup: (request: Request, isLoggedIn: boolean) => Response;
  settings: (request: Request, isLoggedIn: boolean) => Response;
  broadcasts: (request: Request, isLoggedIn: boolean) => Response;
  broadcastNew: (request: Request, isLoggedIn: boolean) => Response;
  broadcastDetail: (request: Request, id: string, isLoggedIn: boolean) => Response;
  broadcastEdit: (request: Request, id: string, isLoggedIn: boolean) => Response;
  subscriptions: (request: Request, isLoggedIn: boolean) => Response;
}

function createDefaultPublicEndpoints(): PublicEndpoints {
  return createPublicEndpoints();
}

function createDefaultPrivateEndpoints(): PrivateEndpoints {
  return createPrivateEndpoints();
}

function isPrivateApiPath(path: string): boolean {
  return (
    path === "/api/connections" ||
    path.startsWith("/api/connections/") ||
    path === "/api/subscriptions" ||
    path.startsWith("/api/subscriptions/") ||
    path === "/api/cohorts" ||
    path.startsWith("/api/cohorts/") ||
    path === "/api/broadcasts" ||
    path.startsWith("/api/broadcasts/")
  );
}

async function dispatch(
  request: Request,
  getPublicEndpoints: () => PublicEndpoints,
  getPrivateEndpoints: () => PrivateEndpoints,
  authorize: (request: Request) => Promise<boolean>
): Promise<Response> {
  const url = new URL(request.url);
  const publicEndpoints = getPublicEndpoints();
  const privateEndpoints = getPrivateEndpoints();

  if (request.method === "GET" && url.pathname === "/api/health") {
    return publicEndpoints.healthHandler();
  }

  if (request.method === "GET" && url.pathname === "/login") {
    return publicEndpoints.pageHandlers.login(request);
  }

  if (request.method === "GET" && url.pathname === "/signup") {
    return publicEndpoints.pageHandlers.signup(request);
  }

  // Protected page routes — require auth, redirect to /login if not authenticated
  const protectedPages = ["/setup", "/settings", "/broadcasts", "/subscriptions"];
  const isProtectedPage =
    request.method === "GET" &&
    (protectedPages.includes(url.pathname) || url.pathname.startsWith("/broadcasts/"));
  if (isProtectedPage) {
    const isLoggedIn = await authorize(request);
    if (!isLoggedIn) {
      return new Response(null, {
        status: 302,
        headers: { location: "/login" },
      });
    }

    if (url.pathname !== "/setup") {
      const configured = await publicEndpoints.checkConnectionsConfigured();
      if (!configured) {
        return new Response(null, {
          status: 302,
          headers: { location: "/setup" },
        });
      }
    }

    if (url.pathname === "/setup") {
      return publicEndpoints.pageHandlers.setup(request, true);
    }
    if (url.pathname === "/settings") {
      return publicEndpoints.pageHandlers.settings(request, true);
    }
    if (url.pathname === "/broadcasts") {
      return publicEndpoints.pageHandlers.broadcasts(request, true);
    }
    if (url.pathname === "/broadcasts/new") {
      return publicEndpoints.pageHandlers.broadcastNew(request, true);
    }
    if (/^\/broadcasts\/[^/]+\/edit$/.test(url.pathname)) {
      const id = url.pathname.split("/")[2] ?? "";
      return publicEndpoints.pageHandlers.broadcastEdit(request, id, true);
    }
    if (/^\/broadcasts\/[^/]+$/.test(url.pathname)) {
      const id = url.pathname.split("/")[2] ?? "";
      return publicEndpoints.pageHandlers.broadcastDetail(request, id, true);
    }
    if (url.pathname === "/subscriptions") {
      return publicEndpoints.pageHandlers.subscriptions(request, true);
    }
  }

  if (request.method === "POST" && url.pathname === "/api/auth/signup") {
    return publicEndpoints.authHandlers.signup(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    return publicEndpoints.authHandlers.login(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    return publicEndpoints.authHandlers.logout(request);
  }

  if (request.method === "POST" && url.pathname === "/api/auth/reset-password") {
    return publicEndpoints.authHandlers.resetPassword(request);
  }

  if (isPrivateApiPath(url.pathname)) {
    const authorized = await authorize(request);
    if (!authorized) {
      return new Response("Unauthorized", { status: 401 });
    }
  }

  if (request.method === "GET" && url.pathname === "/api/connections") {
    return privateEndpoints.connectionHandlers.status(request);
  }

  if (request.method === "POST" && url.pathname === "/api/connections/posthog") {
    return privateEndpoints.connectionHandlers.upsertPosthog(request);
  }

  if (request.method === "DELETE" && url.pathname === "/api/connections/posthog") {
    return privateEndpoints.connectionHandlers.deletePosthog(request);
  }

  if (request.method === "POST" && url.pathname === "/api/connections/resend") {
    return privateEndpoints.connectionHandlers.upsertResend(request);
  }

  if (request.method === "DELETE" && url.pathname === "/api/connections/resend") {
    return privateEndpoints.connectionHandlers.deleteResend(request);
  }

  if (request.method === "GET" && url.pathname === "/api/subscriptions") {
    return privateEndpoints.subscriptionsHandlers.list(request);
  }

  if (request.method === "PATCH" && url.pathname.startsWith("/api/subscriptions/")) {
    const id = url.pathname.slice("/api/subscriptions/".length);
    if (!id) {
      return new Response("Not Found", { status: 404 });
    }
    return privateEndpoints.subscriptionsHandlers.update(request, id);
  }

  if (request.method === "GET" && url.pathname === "/api/cohorts") {
    return privateEndpoints.cohortsHandlers.list(request);
  }

  if (request.method === "GET" && /^\/api\/cohorts\/[^/]+\/count$/.test(url.pathname)) {
    const [, , , cohortId] = url.pathname.split("/");
    return privateEndpoints.cohortsHandlers.countDeliverable(request, cohortId);
  }

  if (request.method === "GET" && url.pathname === "/api/broadcasts") {
    return privateEndpoints.broadcastHandlers.list(request);
  }

  if (request.method === "POST" && url.pathname === "/api/broadcasts") {
    return privateEndpoints.broadcastHandlers.create(request);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.get(request, id);
  }

  if (request.method === "PATCH" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.update(request, id);
  }

  if (request.method === "DELETE" && /^\/api\/broadcasts\/[^/]+$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.remove(request, id);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+\/preview$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.preview(request, id);
  }

  if (request.method === "GET" && /^\/api\/broadcasts\/[^/]+\/stats$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.stats(request, id);
  }

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/preflight$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.preflight(request, id);
  }

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/send$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.send(request, id);
  }

  if (request.method === "POST" && /^\/api\/broadcasts\/[^/]+\/reset$/.test(url.pathname)) {
    const id = url.pathname.split("/")[3] ?? "";
    return privateEndpoints.broadcastHandlers.resetToDraft(request, id);
  }

  if (request.method === "POST" && url.pathname === "/api/webhooks/resend") {
    return publicEndpoints.webhooksHandlers.resend(request);
  }

  if (request.method === "GET" && /^\/unsubscribe\/[^/]+$/.test(url.pathname)) {
    const sendId = url.pathname.split("/")[2] ?? "";
    return publicEndpoints.unsubscribeHandlers.getPage(request, sendId);
  }

  if (request.method === "POST" && /^\/unsubscribe\/[^/]+$/.test(url.pathname)) {
    const sendId = url.pathname.split("/")[2] ?? "";
    return publicEndpoints.unsubscribeHandlers.postPage(request, sendId);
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
    publicEndpoints?: PublicEndpoints;
    privateEndpoints?: PrivateEndpoints;
    authorizeToken?: (token: string) => Promise<boolean>;
    rateLimitStore?: RateLimitStore;
    rateLimitRule?: (request: Request) => { name: string; limit: number; windowMs: number };
    csrfProtectedPath?: (path: string) => boolean;
  } = {}
): (request: Request) => Promise<Response> {
  let cachedPublicEndpoints: PublicEndpoints | undefined = options.publicEndpoints;
  let cachedPrivateEndpoints: PrivateEndpoints | undefined = options.privateEndpoints;

  const getPublicEndpoints = (): PublicEndpoints => {
    if (!cachedPublicEndpoints) {
      const defaults = createDefaultPublicEndpoints();
      cachedPublicEndpoints = {
        ...defaults,
        authHandlers: options.authHandlers ?? defaults.authHandlers,
        webhooksHandlers: options.webhooksHandlers ?? defaults.webhooksHandlers,
        unsubscribeHandlers: options.unsubscribeHandlers ?? defaults.unsubscribeHandlers,
        pageHandlers: options.pageHandlers ?? defaults.pageHandlers
      };
    }

    return cachedPublicEndpoints;
  };

  const getPrivateEndpoints = (): PrivateEndpoints => {
    if (!cachedPrivateEndpoints) {
      const defaults = createDefaultPrivateEndpoints();
      cachedPrivateEndpoints = {
        ...defaults,
        connectionHandlers: options.connectionHandlers ?? defaults.connectionHandlers,
        subscriptionsHandlers: options.subscriptionHandlers ?? defaults.subscriptionsHandlers,
        cohortsHandlers: options.cohortHandlers ?? defaults.cohortsHandlers,
        broadcastHandlers: options.broadcastHandlers ?? defaults.broadcastHandlers
      };
    }

    return cachedPrivateEndpoints;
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
    (request) => dispatch(request, getPublicEndpoints, getPrivateEndpoints, authorize)
  );
}

export const appHandler = createAppHandler({
  appUrl: getConfig().APP_URL
});

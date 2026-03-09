import { T } from "../../lib/db-schema";
import { getModules as getAppModules, type AppModules } from "../../lib/modules";
import { createAuthHandlers } from "./auth";
import { handleHealth } from "./health";
import { createPageHandlers } from "./pages";
import { createUnsubscribeHandlers } from "./unsubscribe";
import { createWebhooksHandlers } from "./webhooks";

export function createPublicEndpoints(modules?: AppModules) {
  let resolvedModules = modules;
  let authHandlers: ReturnType<typeof createAuthHandlers> | undefined;
  let webhooksHandlers: ReturnType<typeof createWebhooksHandlers> | undefined;
  let unsubscribeHandlers: ReturnType<typeof createUnsubscribeHandlers> | undefined;
  const pageHandlers = createPageHandlers();

  const ensureModules = (): AppModules => {
    resolvedModules ??= getAppModules();
    return resolvedModules;
  };

  return {
    authHandlers: {
      signup: (request: Request) => {
        authHandlers ??= createAuthHandlers({
          db: ensureModules().db,
          authClient: ensureModules().authClient
        });
        return authHandlers.signup(request);
      },
      login: (request: Request) => {
        authHandlers ??= createAuthHandlers({
          db: ensureModules().db,
          authClient: ensureModules().authClient
        });
        return authHandlers.login(request);
      },
      logout: (request: Request) => {
        authHandlers ??= createAuthHandlers({
          db: ensureModules().db,
          authClient: ensureModules().authClient
        });
        return authHandlers.logout(request);
      },
      resetPassword: (request: Request) => {
        authHandlers ??= createAuthHandlers({
          db: ensureModules().db,
          authClient: ensureModules().authClient
        });
        return authHandlers.resetPassword(request);
      }
    },
    healthHandler: handleHealth,
    pageHandlers,
    webhooksHandlers: {
      resend: (request: Request) => {
        webhooksHandlers ??= createWebhooksHandlers({
          processor: ensureModules().webhookProcessor
        });
        return webhooksHandlers.resend(request);
      }
    },
    checkConnectionsConfigured: async (): Promise<boolean> => {
      const db = ensureModules().db;
      const [posthog, resend] = await Promise.all([
        db
          .from(T.POSTHOG_CONNECTIONS)
          .select("singleton")
          .eq("singleton", true)
          .maybeSingle(),
        db
          .from(T.RESEND_CONNECTIONS)
          .select("singleton")
          .eq("singleton", true)
          .maybeSingle(),
      ]);
      return Boolean(posthog.data) && Boolean(resend.data);
    },
    unsubscribeHandlers: {
      getPage: (request: Request, sendId: string) => {
        unsubscribeHandlers ??= createUnsubscribeHandlers({
          workflow: ensureModules().unsubscribeWorkflow
        });
        return unsubscribeHandlers.getPage(request, sendId);
      },
      postPage: (request: Request, sendId: string) => {
        unsubscribeHandlers ??= createUnsubscribeHandlers({
          workflow: ensureModules().unsubscribeWorkflow
        });
        return unsubscribeHandlers.postPage(request, sendId);
      }
    }
  };
}

export type PublicEndpoints = ReturnType<typeof createPublicEndpoints>;

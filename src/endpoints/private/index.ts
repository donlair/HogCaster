import { getModules as getAppModules, type AppModules } from "../../lib/modules";
import { createBroadcastHandlers } from "./broadcasts";
import { createCohortsHandlers } from "./cohorts";
import { createConnectionHandlers } from "./connections";
import { createSubscriptionsHandlers } from "./subscriptions";

export function createPrivateEndpoints(modules?: AppModules) {
  let resolvedModules = modules;
  let connectionHandlers: ReturnType<typeof createConnectionHandlers> | undefined;
  let subscriptionsHandlers: ReturnType<typeof createSubscriptionsHandlers> | undefined;
  let cohortsHandlers: ReturnType<typeof createCohortsHandlers> | undefined;
  let broadcastHandlers: ReturnType<typeof createBroadcastHandlers> | undefined;

  const ensureModules = (): AppModules => {
    resolvedModules ??= getAppModules();
    return resolvedModules;
  };

  return {
    connectionHandlers: {
      status: (request?: Request) => {
        connectionHandlers ??= createConnectionHandlers({
          db: ensureModules().db,
          secretProvider: ensureModules().secretProvider
        });
        return connectionHandlers.status(request);
      },
      upsertPosthog: (request: Request) => {
        connectionHandlers ??= createConnectionHandlers({
          db: ensureModules().db,
          secretProvider: ensureModules().secretProvider
        });
        return connectionHandlers.upsertPosthog(request);
      },
      deletePosthog: (request?: Request) => {
        connectionHandlers ??= createConnectionHandlers({
          db: ensureModules().db,
          secretProvider: ensureModules().secretProvider
        });
        return connectionHandlers.deletePosthog(request);
      },
      upsertResend: (request: Request) => {
        connectionHandlers ??= createConnectionHandlers({
          db: ensureModules().db,
          secretProvider: ensureModules().secretProvider
        });
        return connectionHandlers.upsertResend(request);
      },
      deleteResend: (request?: Request) => {
        connectionHandlers ??= createConnectionHandlers({
          db: ensureModules().db,
          secretProvider: ensureModules().secretProvider
        });
        return connectionHandlers.deleteResend(request);
      }
    },
    subscriptionsHandlers: {
      list: (request: Request) => {
        subscriptionsHandlers ??= createSubscriptionsHandlers({
          manager: ensureModules().subscriptionManager
        });
        return subscriptionsHandlers.list(request);
      },
      update: (request: Request, id: string) => {
        subscriptionsHandlers ??= createSubscriptionsHandlers({
          manager: ensureModules().subscriptionManager
        });
        return subscriptionsHandlers.update(request, id);
      }
    },
    cohortsHandlers: {
      list: (request?: Request) => {
        cohortsHandlers ??= createCohortsHandlers({
          posthogClient: ensureModules().posthogClient,
          subscriptionManager: ensureModules().subscriptionManager
        });
        return cohortsHandlers.list(request);
      },
      countDeliverable: (request: Request, cohortId: string) => {
        cohortsHandlers ??= createCohortsHandlers({
          posthogClient: ensureModules().posthogClient,
          subscriptionManager: ensureModules().subscriptionManager
        });
        return cohortsHandlers.countDeliverable(request, cohortId);
      }
    },
    broadcastHandlers: {
      list: (request: Request) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.list(request);
      },
      get: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.get(request, id);
      },
      create: (request: Request) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.create(request);
      },
      update: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.update(request, id);
      },
      remove: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.remove(request, id);
      },
      preview: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.preview(request, id);
      },
      stats: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.stats(request, id);
      },
      preflight: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.preflight(request, id);
      },
      send: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.send(request, id);
      },
      resetToDraft: (request: Request, id: string) => {
        broadcastHandlers ??= createBroadcastHandlers({
          manager: ensureModules().broadcastManager,
          compliancePreflight: ensureModules().compliancePreflight,
          enqueueSendEvent: ensureModules().enqueueSendEvent
        });
        return broadcastHandlers.resetToDraft(request, id);
      }
    }
  };
}

export type PrivateEndpoints = ReturnType<typeof createPrivateEndpoints>;

import { createAuthClient } from "@/lib/auth-client";
import { createDbClient } from "@/lib/db";
import { inngest } from "@/inngest/client";
import type { PostHogClient } from "@/modules/posthog-client";
import { createBroadcastManager } from "@/modules/broadcast-manager";
import { createWebhookProcessor } from "@/modules/webhook-processor";
import { createUnsubscribeHandler } from "@/modules/unsubscribe-handler";
import { createSubscriptionManager } from "@/modules/subscription-manager";
import { createCompliancePreflight } from "@/modules/compliance-preflight";
import { createBroadcastHandlers } from "@/routes/handlers/broadcasts";
import { createConnectionHandlers } from "@/routes/handlers/connections";
import { createCohortsHandlers } from "@/routes/handlers/cohorts";
import { createSubscriptionsHandlers } from "@/routes/handlers/subscriptions";
import { createUnsubscribeHandlers } from "@/routes/handlers/unsubscribe";
import { createWebhooksHandlers } from "@/routes/handlers/webhooks";
import { createSecretProvider } from "@/modules/secrets";

export interface AppModules {
  authClient: ReturnType<typeof createAuthClient>;
  db: ReturnType<typeof createDbClient>;
  connectionHandlers: ReturnType<typeof createConnectionHandlers>;
  subscriptionsHandlers: ReturnType<typeof createSubscriptionsHandlers>;
  cohortsHandlers: ReturnType<typeof createCohortsHandlers>;
  broadcastHandlers: ReturnType<typeof createBroadcastHandlers>;
  webhooksHandlers: ReturnType<typeof createWebhooksHandlers>;
  unsubscribeHandlers: ReturnType<typeof createUnsubscribeHandlers>;
}

let cachedModules: AppModules | undefined;

export function getModules(): AppModules {
  if (cachedModules) {
    return cachedModules;
  }

  const db = createDbClient();
  const authClient = createAuthClient();
  const preferred = process.env.SECRET_PROVIDER === "encrypted_db" ? "encrypted_db" : "supabase_vault";
  const secretProvider = createSecretProvider(db, {
    preferred,
    encryptionKeyBase64: process.env.SECRET_ENCRYPTION_KEY
  });
  const subscriptionManager = createSubscriptionManager(db);

  const unavailablePosthogClient: PostHogClient = {
    async validateConnection() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    },
    async listCohorts() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    },
    async getCohort() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    },
    async getCohortMembers() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    },
    async *getAllCohortMembers() {
      yield { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    }
  };

  const posthogClient: PostHogClient = unavailablePosthogClient;
  const webhookProcessor = createWebhookProcessor({
    db,
    subscriptionManager,
    webhookSecret: process.env.RESEND_WEBHOOK_SECRET ?? ""
  });
  const unsubscribeHandler = createUnsubscribeHandler({
    db,
    subscriptionManager
  });
  const broadcastManager = createBroadcastManager({
    db,
    posthogClient,
    subscriptionManager
  });
  const compliancePreflight = createCompliancePreflight({
    db,
    secretProvider,
    appUrl: process.env.APP_URL
  });

  cachedModules = {
    authClient,
    db,
    connectionHandlers: createConnectionHandlers({ db, secretProvider }),
    subscriptionsHandlers: createSubscriptionsHandlers({ manager: subscriptionManager }),
    cohortsHandlers: createCohortsHandlers({
      posthogClient,
      subscriptionManager
    }),
    broadcastHandlers: createBroadcastHandlers({
      manager: broadcastManager,
      compliancePreflight,
      enqueueSendEvent: async (broadcastId: string) => {
        await inngest.send({
          name: "broadcast/send",
          data: { broadcastId }
        });
      }
    }),
    webhooksHandlers: createWebhooksHandlers({ processor: webhookProcessor }),
    unsubscribeHandlers: createUnsubscribeHandlers({ handler: unsubscribeHandler })
  };

  return cachedModules;
}

export function resetModulesForTests(): void {
  cachedModules = undefined;
}

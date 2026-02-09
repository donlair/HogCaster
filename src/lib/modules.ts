import { createAuthClient } from "@/lib/auth-client";
import { createDbClient, createWebhookDbClient } from "@/lib/db";
import { T } from "@/lib/db-schema";
import { inngest } from "@/inngest/client";
import { createPostHogClient, type PostHogClient } from "@/modules/posthog-client";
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

async function loadPosthogClient(
  db: ReturnType<typeof createDbClient>,
  secretProvider: ReturnType<typeof createSecretProvider>
): Promise<PostHogClient | null> {
  const result = await db
    .from(T.POSTHOG_CONNECTIONS)
    .select("instance_url,project_id,api_key_secret_id,project_api_key_secret_id")
    .eq("singleton", true)
    .maybeSingle();

  if (result.error || !result.data) {
    return null;
  }

  const row = result.data as {
    instance_url: string;
    project_id: string;
    api_key_secret_id: string;
    project_api_key_secret_id: string;
  };

  const [apiKey, projectApiKey] = await Promise.all([
    secretProvider.readSecret(row.api_key_secret_id),
    secretProvider.readSecret(row.project_api_key_secret_id)
  ]);

  if (!apiKey.ok || !projectApiKey.ok) {
    return null;
  }

  return createPostHogClient({
    instanceUrl: row.instance_url,
    projectId: row.project_id,
    apiKey: apiKey.value,
    projectApiKey: projectApiKey.value
  });
}

function createNotConnectedPosthogClient(): PostHogClient {
  return {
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
    },
    async capture() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    },
    async captureBatch() {
      return { ok: false, error: { code: "NOT_CONNECTED", message: "PostHog not connected" } };
    }
  };
}

function createLazyPosthogClient(
  db: ReturnType<typeof createDbClient>,
  secretProvider: ReturnType<typeof createSecretProvider>
): PostHogClient {
  const notConnected = createNotConnectedPosthogClient();
  let resolved: PostHogClient | null | undefined;

  const getClient = async (): Promise<PostHogClient> => {
    if (resolved) {
      return resolved;
    }

    const client = await loadPosthogClient(db, secretProvider);
    resolved = client ?? null;
    return resolved ?? notConnected;
  };

  return {
    async validateConnection(input) {
      const client = await getClient();
      return client.validateConnection(input);
    },
    async listCohorts() {
      const client = await getClient();
      return client.listCohorts();
    },
    async getCohort(cohortId) {
      const client = await getClient();
      return client.getCohort(cohortId);
    },
    async getCohortMembers(cohortId, page) {
      const client = await getClient();
      return client.getCohortMembers(cohortId, page);
    },
    async *getAllCohortMembers(cohortId) {
      const client = await getClient();
      for await (const entry of client.getAllCohortMembers(cohortId)) {
        yield entry;
      }
    },
    async capture(event) {
      const client = await getClient();
      return client.capture(event);
    },
    async captureBatch(input) {
      const client = await getClient();
      return client.captureBatch(input);
    }
  };
}

export function getModules(): AppModules {
  if (cachedModules) {
    return cachedModules;
  }

  const db = createDbClient();
  const webhookDb = createWebhookDbClient() ?? db;
  const authClient = createAuthClient();
  const preferred = process.env.SECRET_PROVIDER === "encrypted_db" ? "encrypted_db" : "supabase_vault";
  const secretProvider = createSecretProvider(db, {
    preferred,
    encryptionKeyBase64: process.env.SECRET_ENCRYPTION_KEY
  });
  const subscriptionManager = createSubscriptionManager(db);
  const webhookSubscriptionManager = createSubscriptionManager(webhookDb);
  const posthogClient = createLazyPosthogClient(db, secretProvider);
  const webhookProcessor = createWebhookProcessor({
    db: webhookDb,
    subscriptionManager: webhookSubscriptionManager,
    posthogClient,
    webhookSecret: process.env.RESEND_WEBHOOK_SECRET ?? ""
  });
  const unsubscribeHandler = createUnsubscribeHandler({
    db: webhookDb,
    subscriptionManager: webhookSubscriptionManager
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

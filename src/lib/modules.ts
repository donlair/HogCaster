import { createAuthClient } from "@/lib/auth-client";
import { createDbClient } from "@/lib/db";
import { type PostHogClient } from "@/modules/posthog-client";
import { createSubscriptionManager } from "@/modules/subscription-manager";
import { createConnectionHandlers } from "@/routes/handlers/connections";
import { createCohortsHandlers } from "@/routes/handlers/cohorts";
import { createSubscriptionsHandlers } from "@/routes/handlers/subscriptions";
import { createSecretProvider } from "@/modules/secrets";

export interface AppModules {
  authClient: ReturnType<typeof createAuthClient>;
  db: ReturnType<typeof createDbClient>;
  connectionHandlers: ReturnType<typeof createConnectionHandlers>;
  subscriptionsHandlers: ReturnType<typeof createSubscriptionsHandlers>;
  cohortsHandlers: ReturnType<typeof createCohortsHandlers>;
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

  cachedModules = {
    authClient,
    db,
    connectionHandlers: createConnectionHandlers({ db, secretProvider }),
    subscriptionsHandlers: createSubscriptionsHandlers({ manager: subscriptionManager }),
    cohortsHandlers: createCohortsHandlers({
      posthogClient,
      subscriptionManager
    })
  };

  return cachedModules;
}

export function resetModulesForTests(): void {
  cachedModules = undefined;
}

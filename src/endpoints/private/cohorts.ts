import { json } from "../../lib/http";
import type { PostHogClient } from "../../modules/posthog-client";
import { extractMemberEmail } from "../../modules/posthog-client/person-mappers";
import type { SubscriptionManager } from "../../modules/subscription-manager";

interface CohortsHandlersDeps {
  posthogClient: PostHogClient;
  subscriptionManager: SubscriptionManager;
}

export function createCohortsHandlers(deps: CohortsHandlersDeps) {
  return {
    list: async (_request?: Request): Promise<Response> => {
      const result = await deps.posthogClient.listCohorts();
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 502 });
      }

      return json({ data: result.value });
    },

    countDeliverable: async (_request: Request, cohortId: string): Promise<Response> => {
      const emails: string[] = [];

      for await (const entry of deps.posthogClient.getAllCohortMembers(cohortId)) {
        if (!entry.ok) {
          return json({ error: entry.error.message }, { status: 502 });
        }

        const email = extractMemberEmail(entry.value);
        if (email) {
          emails.push(email);
        }
      }

      const filtered = await deps.subscriptionManager.filterSubscribed(emails);
      if (!filtered.ok) {
        return json({ error: filtered.error.message }, { status: 500 });
      }

      return json({ data: { cohortId, deliverableCount: filtered.value.length } });
    }
  };
}

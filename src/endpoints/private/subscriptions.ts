import type { SubscriptionManager, SubscriptionStatus } from "../../modules/subscription-manager";
import { json } from "../../lib/http";
import { parseJsonWithSchema } from "../../lib/validation";
import { updateSubscriptionSchema } from "../../routes/schemas";

interface SubscriptionsHandlersDeps {
  manager: SubscriptionManager;
}

function parseStatus(value: string | null): SubscriptionStatus | undefined {
  if (!value) {
    return undefined;
  }

  if (["subscribed", "unsubscribed", "bounced", "soft_bounced", "complained"].includes(value)) {
    return value as SubscriptionStatus;
  }

  return undefined;
}

export function createSubscriptionsHandlers(deps: SubscriptionsHandlersDeps) {
  return {
    list: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const status = parseStatus(url.searchParams.get("status"));
      const search = url.searchParams.get("search") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? "20");
      const offset = Number(url.searchParams.get("offset") ?? "0");

      const result = await deps.manager.listSubscriptions({ status, search, limit, offset });
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 500 });
      }

      return json({
        data: result.value.items,
        pagination: {
          total: result.value.total,
          limit,
          offset,
          hasMore: offset + limit < result.value.total
        }
      });
    },

    update: async (request: Request, id: string): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, updateSubscriptionSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const body = parsed.value;

      // Resolve email by subscription id.
      const list = await deps.manager.listSubscriptions({ limit: 1, offset: 0 });
      if (!list.ok) {
        return json({ error: "Failed to load subscription" }, { status: 500 });
      }

      const item = list.value.items.find((row) => row.id === id);
      if (!item) {
        return json({ error: "Subscription not found" }, { status: 404 });
      }

      const action = body.status === "subscribed" ? deps.manager.resubscribe(item.email) : deps.manager.unsubscribe(item.email);
      const result = await action;
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 500 });
      }

      return json({ data: { id, status: body.status } });
    }
  };
}

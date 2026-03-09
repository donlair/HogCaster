import type { SupabaseClient } from "@supabase/supabase-js";
import { T } from "../../lib/db-schema";
import { err, ok, type ModuleError, type Result } from "../../lib/result";
import type { SubscriptionManager } from "../subscription-manager";

export interface UnsubscribeContext {
  sendId: string;
  email: string;
  broadcastId: string;
  broadcastName: string;
  alreadyUnsubscribed: boolean;
}

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

interface BroadcastSendRow {
  broadcast_id: string;
  recipient_email: string;
}

interface BroadcastRow {
  name: string;
}

function isBroadcastSendRow(value: unknown): value is BroadcastSendRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.broadcast_id === "string" && typeof row.recipient_email === "string";
}

function isBroadcastRow(value: unknown): value is BroadcastRow {
  if (!value || typeof value !== "object") return false;
  return typeof (value as Record<string, unknown>).name === "string";
}

export function createUnsubscribeWorkflow(deps: {
  db: SupabaseClient;
  subscriptionManager: SubscriptionManager;
}) {
  const getUnsubscribePage = async (sendId: string): Promise<Result<UnsubscribeContext, ModuleError>> => {
    const send = await deps.db
      .from(T.BROADCAST_SENDS)
      .select("id, broadcast_id, recipient_email")
      .eq("id", sendId)
      .maybeSingle();

    if (send.error || !send.data) {
      return err(toError("SEND_NOT_FOUND", "Invalid unsubscribe link", { sendId }));
    }

    if (!isBroadcastSendRow(send.data)) {
      return err(toError("SEND_NOT_FOUND", "Invalid unsubscribe link", { sendId }));
    }

    const broadcastId = send.data.broadcast_id;
    const email = send.data.recipient_email;

    const broadcast = await deps.db
      .from(T.BROADCASTS)
      .select("id, name")
      .eq("id", broadcastId)
      .maybeSingle();

    if (broadcast.error || !broadcast.data || !isBroadcastRow(broadcast.data)) {
      return err(toError("NOT_FOUND", "Broadcast not found", { broadcastId }));
    }

    const subscribed = await deps.subscriptionManager.isSubscribed(email);
    if (!subscribed.ok) {
      return err(subscribed.error);
    }

    return ok({
      sendId,
      email,
      broadcastId,
      broadcastName: broadcast.data.name,
      alreadyUnsubscribed: !subscribed.value
    });
  };

  const processUnsubscribe = async (sendId: string): Promise<Result<UnsubscribeContext, ModuleError>> => {
    const context = await getUnsubscribePage(sendId);
    if (!context.ok) {
      return context;
    }

    const result = await deps.subscriptionManager.unsubscribe(context.value.email);
    if (!result.ok) {
      return err(result.error);
    }

    return ok({ ...context.value, alreadyUnsubscribed: true });
  };

  return {
    getUnsubscribePage,
    processUnsubscribe
  };
}

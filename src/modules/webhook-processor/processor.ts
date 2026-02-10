import { Webhook } from "svix";
import { T } from "@/lib/db-schema";
import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type { SupabaseClient } from "@supabase/supabase-js";
import { transformWebhookEvent } from "@/modules/event-forwarder";
import type { PostHogClient } from "@/modules/posthog-client";
import type { SubscriptionManager } from "@/modules/subscription-manager";

type WebhookType =
  | "email.sent"
  | "email.delivered"
  | "email.opened"
  | "email.clicked"
  | "email.bounced"
  | "email.complained"
  | "email.delivery_delayed"
  | "email.failed";

interface ParsedWebhookEvent {
  id: string;
  type: WebhookType;
  createdAt: string;
  data: {
    emailId: string;
    to: string[];
    subject?: string;
    tags?: Record<string, string> | Array<{ name: string; value: string }>;
    bounce?: { type?: string; subType?: string; message?: string; diagnosticCode?: string };
    click?: { link?: string; ipAddress?: string; userAgent?: string; timestamp?: string };
    [key: string]: unknown;
  };
}

interface BroadcastSendUpdateRow {
  recipient_email?: string;
}

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

function normalizeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of headers.entries()) {
    out[key.toLowerCase()] = value;
  }
  return out;
}

function statusFromType(type: WebhookType): string | null {
  const map: Record<WebhookType, string | null> = {
    "email.sent": "sent",
    "email.delivered": "delivered",
    "email.opened": "delivered",
    "email.clicked": "delivered",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.delivery_delayed": "sent",
    "email.failed": "failed"
  };

  return map[type] ?? null;
}

function fieldFromType(type: WebhookType): string | null {
  const map: Record<WebhookType, string | null> = {
    "email.sent": "sent_at",
    "email.delivered": "delivered_at",
    "email.opened": "opened_at",
    "email.clicked": "clicked_at",
    "email.bounced": "bounced_at",
    "email.complained": "complained_at",
    "email.delivery_delayed": "delayed_at",
    "email.failed": "failed_at"
  };

  return map[type] ?? null;
}

function parsePayload(rawBody: string, headers: Record<string, string>): Result<ParsedWebhookEvent, ModuleError> {
  let parsed: {
    type?: string;
    created_at?: string;
    data?: {
      email_id?: string;
      to?: string[];
      subject?: string;
      tags?: Record<string, string> | Array<{ name: string; value: string }>;
      bounce?: { type?: string; subType?: string; message?: string; diagnosticCode?: string };
      click?: { link?: string; ipAddress?: string; userAgent?: string; timestamp?: string };
      [key: string]: unknown;
    };
  };

  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return err(toError("INVALID_PAYLOAD", "Malformed webhook payload"));
  }

  const type = parsed.type as WebhookType | undefined;
  const emailId = parsed.data?.email_id;
  const svixId = headers["svix-id"];

  if (!svixId || !type || !emailId || !parsed.created_at || !parsed.data) {
    return err(toError("INVALID_PAYLOAD", "Missing required webhook fields"));
  }

  return ok({
    id: svixId,
    type,
    createdAt: parsed.created_at,
    data: {
      emailId,
      to: parsed.data.to ?? [],
      subject: parsed.data.subject,
      tags: parsed.data.tags,
      bounce: parsed.data.bounce,
      click: parsed.data.click
    }
  });
}

function isBroadcastSendUpdateRow(value: unknown): value is BroadcastSendUpdateRow {
  return Boolean(value) && typeof value === "object";
}

export function createWebhookProcessor(deps: {
  db: SupabaseClient;
  subscriptionManager: SubscriptionManager;
  posthogClient: PostHogClient;
  webhookSecret: string;
  maxAgeSeconds?: number;
}) {
  const maxAge = deps.maxAgeSeconds ?? 300;

  const verifyOnly = async (rawBody: string, headers: Headers): Promise<Result<void, ModuleError>> => {
    const normalized = normalizeHeaders(headers);
    const svixId = normalized["svix-id"];
    const svixTimestamp = normalized["svix-timestamp"];
    const svixSignature = normalized["svix-signature"];

    if (!svixId || !svixTimestamp || !svixSignature) {
      return err(toError("MISSING_SIGNATURE", "Missing svix signature headers"));
    }

    const ts = Number(svixTimestamp);
    if (!Number.isFinite(ts)) {
      return err(toError("INVALID_SIGNATURE", "Invalid svix timestamp"));
    }

    if (Math.abs(Math.floor(Date.now() / 1000) - ts) > maxAge) {
      return err(toError("EXPIRED_TIMESTAMP", "Webhook timestamp outside replay window"));
    }

    try {
      const verifier = new Webhook(deps.webhookSecret);
      verifier.verify(rawBody, {
        "svix-id": svixId,
        "svix-timestamp": svixTimestamp,
        "svix-signature": svixSignature
      });
      return ok(undefined);
    } catch (error) {
      return err(toError("INVALID_SIGNATURE", "Invalid webhook signature", { error: String(error) }));
    }
  };

  const process = async (
    rawBody: string,
    headers: Headers
  ): Promise<Result<{ event: ParsedWebhookEvent; isDuplicate: boolean }, ModuleError>> => {
    const verification = await verifyOnly(rawBody, headers);
    if (!verification.ok) {
      return verification;
    }

    const normalizedHeaders = normalizeHeaders(headers);
    const parsed = parsePayload(rawBody, normalizedHeaders);
    if (!parsed.ok) {
      return parsed;
    }

    const dedupeInsert = await deps.db.from(T.WEBHOOK_EVENTS).insert({
      event_id: parsed.value.id,
      event_type: parsed.value.type
    });

    if (dedupeInsert.error?.code === "23505") {
      return ok({ event: parsed.value, isDuplicate: true });
    }

    if (dedupeInsert.error) {
      return err(toError("DATABASE_ERROR", "Failed to record webhook event", { error: dedupeInsert.error.message }));
    }

    const updatePayload: Record<string, unknown> = {};
    const status = statusFromType(parsed.value.type);
    const timestampField = fieldFromType(parsed.value.type);

    if (status) updatePayload.status = status;
    if (timestampField) updatePayload[timestampField] = parsed.value.createdAt;

    if (parsed.value.type === "email.failed" && parsed.value.data.bounce?.message) {
      updatePayload.error = parsed.value.data.bounce.message;
    }

    const updateResult = await deps.db
      .from(T.BROADCAST_SENDS)
      .update(updatePayload)
      .eq("resend_email_id", parsed.value.data.emailId)
      .select("id, recipient_email")
      .maybeSingle();

    if (updateResult.error) {
      return err(toError("DATABASE_ERROR", "Failed to update broadcast send", { error: updateResult.error.message }));
    }

    const recipient = isBroadcastSendUpdateRow(updateResult.data)
      ? updateResult.data.recipient_email
      : undefined;

    if (recipient && parsed.value.type === "email.complained") {
      await deps.subscriptionManager.processDeliveryEvent(recipient, "complained");
    }

    if (recipient && parsed.value.type === "email.bounced") {
      const bounceType = parsed.value.data.bounce?.type?.toLowerCase() ?? "soft";
      await deps.subscriptionManager.processDeliveryEvent(
        recipient,
        bounceType.includes("permanent") || bounceType.includes("hard") ? "bounce_hard" : "bounce_soft"
      );
    }

    const forwarded = transformWebhookEvent(
      {
        type: parsed.value.type,
        createdAt: parsed.value.createdAt,
        data: {
          emailId: parsed.value.data.emailId,
          to: parsed.value.data.to,
          subject: parsed.value.data.subject,
          tags: parsed.value.data.tags,
          click: parsed.value.data.click,
          bounce: parsed.value.data.bounce
        }
      },
      {
        recipient_email: recipient
      }
    );
    if (!forwarded.ok) {
      console.warn("Failed to transform webhook event for PostHog capture", {
        eventId: parsed.value.id,
        type: parsed.value.type,
        error: forwarded.error
      });
      return ok({ event: parsed.value, isDuplicate: false });
    }

    const capture = await deps.posthogClient.capture({
      event: forwarded.value.event,
      distinctId: forwarded.value.distinctId,
      properties: forwarded.value.properties,
      timestamp: forwarded.value.timestamp
    });
    if (!capture.ok) {
      console.warn("Failed to capture webhook event in PostHog", {
        eventId: parsed.value.id,
        type: parsed.value.type,
        error: capture.error
      });
    }

    return ok({ event: parsed.value, isDuplicate: false });
  };

  return {
    verifyOnly,
    process
  };
}

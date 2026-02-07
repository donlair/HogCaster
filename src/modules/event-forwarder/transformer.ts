import { err, ok, type ModuleError, type Result } from "@/lib/result";

export interface ResendWebhookEvent {
  type: string;
  createdAt: string;
  data: {
    emailId: string;
    to: string[];
    subject?: string;
    tags?: Record<string, string>;
    [key: string]: unknown;
  };
}

export interface ForwardedEvent {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
  timestamp: string;
}

const EVENT_NAME_MAP: Record<string, string> = {
  "email.sent": "email_sent",
  "email.delivered": "email_delivered",
  "email.opened": "email_opened",
  "email.clicked": "email_clicked",
  "email.bounced": "email_bounced",
  "email.complained": "email_complained",
  "email.delivery_delayed": "email_delivery_delayed",
  "email.failed": "email_failed"
};

const LAST_SET_MAP: Record<string, string | undefined> = {
  "email.sent": "last_email_sent_at",
  "email.delivered": "last_email_delivered_at",
  "email.opened": "last_email_opened_at",
  "email.clicked": "last_email_clicked_at",
  "email.bounced": "last_email_bounced_at",
  "email.complained": "last_email_complained_at",
  "email.failed": "last_email_failed_at"
};

const FIRST_SET_ONCE_MAP: Record<string, string | undefined> = {
  "email.sent": "first_email_sent_at",
  "email.delivered": "first_email_delivered_at",
  "email.opened": "first_email_opened_at",
  "email.clicked": "first_email_clicked_at",
  "email.bounced": "first_email_bounced_at",
  "email.complained": "first_email_complained_at",
  "email.failed": "first_email_failed_at"
};

export function mapEventName(resendType: string): string {
  return EVENT_NAME_MAP[resendType] ?? "unknown_event";
}

export function extractDistinctId(event: ResendWebhookEvent): string | undefined {
  return event.data.tags?.distinct_id;
}

export function isUnsubscribeEvent(event: ResendWebhookEvent): boolean {
  return event.type === "email.complained" || event.type === "email.bounced";
}

export function transformWebhookEvent(
  webhookEvent: ResendWebhookEvent,
  broadcastSend?: { broadcast_id?: string; recipient_email?: string }
): Result<ForwardedEvent, ModuleError> {
  const distinctId = extractDistinctId(webhookEvent);
  if (!distinctId) {
    return err({ code: "MISSING_DISTINCT_ID", message: "distinct_id tag is required" });
  }

  const eventName = mapEventName(webhookEvent.type);
  if (eventName === "unknown_event") {
    return err({ code: "UNKNOWN_EVENT_TYPE", message: `Unsupported event type: ${webhookEvent.type}` });
  }

  const lastField = LAST_SET_MAP[webhookEvent.type];
  const firstField = FIRST_SET_ONCE_MAP[webhookEvent.type];

  const properties: Record<string, unknown> = {
    email_id: webhookEvent.data.emailId,
    email: broadcastSend?.recipient_email ?? webhookEvent.data.to[0] ?? "",
    subject: webhookEvent.data.subject ?? "",
    broadcast_id: broadcastSend?.broadcast_id ?? webhookEvent.data.tags?.broadcast_id,
    $lib: "hogcaster"
  };

  if (lastField) {
    properties.$set = { [lastField]: webhookEvent.createdAt };
  }
  if (firstField) {
    properties.$set_once = { [firstField]: webhookEvent.createdAt };
  }

  return ok({
    distinctId,
    event: eventName,
    properties,
    timestamp: webhookEvent.createdAt
  });
}

import type { ModuleError, Result } from "../../lib/result";

export type SubscriptionStatus =
  | "subscribed"
  | "unsubscribed"
  | "bounced"
  | "soft_bounced"
  | "complained";

export interface SubscriptionRecord {
  id: string;
  email: string;
  status: SubscriptionStatus;
  posthog_distinct_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionManager {
  ensureSubscription(email: string, distinctId?: string): Promise<Result<SubscriptionRecord, ModuleError>>;
  filterSubscribed(emails: string[]): Promise<Result<string[], ModuleError>>;
  unsubscribe(email: string): Promise<Result<void, ModuleError>>;
  resubscribe(email: string): Promise<Result<void, ModuleError>>;
  isSubscribed(email: string): Promise<Result<boolean, ModuleError>>;
  getSubscriptionStatuses(emails: string[]): Promise<Result<Record<string, SubscriptionStatus>, ModuleError>>;
  processDeliveryEvent(email: string, eventType: "bounce_soft" | "bounce_hard" | "complained"):
    Promise<Result<void, ModuleError>>;
  listSubscriptions(filters: {
    status?: SubscriptionStatus;
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<Result<{ items: SubscriptionRecord[]; total: number }, ModuleError>>;
  getStats(): Promise<Result<Record<SubscriptionStatus, number>, ModuleError>>;
}

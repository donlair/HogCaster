import type { SupabaseClient } from "@supabase/supabase-js";
import { T } from "@/lib/db-schema";
import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type { SubscriptionManager, SubscriptionRecord, SubscriptionStatus } from "./types";

const STATUS_PRIORITY: SubscriptionStatus[] = [
  "complained",
  "bounced",
  "soft_bounced",
  "unsubscribed",
  "subscribed"
];

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isDeliverable(status: SubscriptionStatus | null | undefined): boolean {
  return !status || status === "subscribed";
}

function hasSubscriptionStatus(value: unknown): value is { status?: SubscriptionStatus } {
  return Boolean(value) && typeof value === "object";
}

function hasPosthogDistinctId(value: unknown): value is { posthog_distinct_id?: string } {
  return Boolean(value) && typeof value === "object";
}

export function highestPriorityStatus(statuses: SubscriptionStatus[]): SubscriptionStatus {
  return [...statuses].sort((a, b) => STATUS_PRIORITY.indexOf(a) - STATUS_PRIORITY.indexOf(b))[0] ?? "subscribed";
}

export function createSubscriptionManager(db: SupabaseClient): SubscriptionManager {
  return {
    async ensureSubscription(email, distinctId): Promise<Result<SubscriptionRecord, ModuleError>> {
      const normalized = normalizeEmail(email);

      const result = await db
        .from(T.SUBSCRIPTIONS)
        .upsert(
          {
            email: normalized,
            posthog_distinct_id: distinctId ?? normalized,
            status: "subscribed"
          },
          { onConflict: "email", ignoreDuplicates: true }
        )
        .select("id, email, status, posthog_distinct_id, created_at, updated_at")
        .single();

      if (result.error || !result.data) {
        const existing = await db
          .from(T.SUBSCRIPTIONS)
          .select("id, email, status, posthog_distinct_id, created_at, updated_at")
          .eq("email", normalized)
          .single();

        if (existing.error || !existing.data) {
          return err(toError("DATABASE_ERROR", "Failed to ensure subscription", { error: result.error?.message }));
        }

        return ok(existing.data as SubscriptionRecord);
      }

      return ok(result.data as SubscriptionRecord);
    },

    async filterSubscribed(emails): Promise<Result<string[], ModuleError>> {
      if (emails.length === 0) {
        return ok([]);
      }

      const normalized = emails.map(normalizeEmail);
      const result = await db.from(T.SUBSCRIPTIONS).select("email, status").in("email", normalized);

      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to filter subscriptions", { error: result.error.message }));
      }

      const known = new Map<string, SubscriptionStatus>();
      for (const row of (result.data ?? []) as Array<{ email: string; status: SubscriptionStatus }>) {
        known.set(row.email, row.status);
      }

      return ok(normalized.filter((email) => isDeliverable(known.get(email))));
    },

    async unsubscribe(email): Promise<Result<void, ModuleError>> {
      const result = await db
        .from(T.SUBSCRIPTIONS)
        .update({ status: "unsubscribed", unsubscribed_at: new Date().toISOString() })
        .eq("email", normalizeEmail(email));

      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to unsubscribe", { error: result.error.message }));
      }

      return ok(undefined);
    },

    async resubscribe(email): Promise<Result<void, ModuleError>> {
      const result = await db
        .from(T.SUBSCRIPTIONS)
        .update({ status: "subscribed" })
        .eq("email", normalizeEmail(email));

      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to resubscribe", { error: result.error.message }));
      }

      return ok(undefined);
    },

    async isSubscribed(email): Promise<Result<boolean, ModuleError>> {
      const result = await db
        .from(T.SUBSCRIPTIONS)
        .select("status")
        .eq("email", normalizeEmail(email))
        .maybeSingle();

      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to read subscription", { error: result.error.message }));
      }

      const status = hasSubscriptionStatus(result.data) ? result.data.status : undefined;
      return ok(isDeliverable(status));
    },

    async getSubscriptionStatuses(emails): Promise<Result<Record<string, SubscriptionStatus>, ModuleError>> {
      if (emails.length === 0) {
        return ok({});
      }

      const normalized = emails.map(normalizeEmail);
      const result = await db.from(T.SUBSCRIPTIONS).select("email, status").in("email", normalized);

      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to list statuses", { error: result.error.message }));
      }

      const statuses: Record<string, SubscriptionStatus> = {};
      for (const row of (result.data ?? []) as Array<{ email: string; status: SubscriptionStatus }>) {
        statuses[row.email] = row.status;
      }

      return ok(statuses);
    },

    async processDeliveryEvent(email, eventType): Promise<Result<void, ModuleError>> {
      const normalized = normalizeEmail(email);

      if (eventType === "complained") {
        const result = await db
          .from(T.SUBSCRIPTIONS)
          .update({ status: "complained", complained_at: new Date().toISOString() })
          .eq("email", normalized);

        if (result.error) {
          return err(toError("DATABASE_ERROR", "Failed to record complaint", { error: result.error.message }));
        }

        return ok(undefined);
      }

      if (eventType === "bounce_hard") {
        const result = await db
          .from(T.SUBSCRIPTIONS)
          .update({ status: "bounced", bounced_at: new Date().toISOString() })
          .eq("email", normalized);

        if (result.error) {
          return err(toError("DATABASE_ERROR", "Failed to record hard bounce", { error: result.error.message }));
        }

        return ok(undefined);
      }

      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const byEmail = await db.from(T.SUBSCRIPTIONS).select("posthog_distinct_id").eq("email", normalized).maybeSingle();
      if (byEmail.error) {
        return err(toError("DATABASE_ERROR", "Failed to lookup subscription", { error: byEmail.error.message }));
      }

      const distinctId = hasPosthogDistinctId(byEmail.data)
        ? byEmail.data.posthog_distinct_id ?? normalized
        : normalized;
      const insertResult = await db.from(T.SOFT_BOUNCES).insert({ posthog_distinct_id: distinctId, bounced_at: new Date().toISOString() });
      if (insertResult.error) {
        console.warn("Failed to insert soft_bounce record", { email: normalized, error: insertResult.error.message });
      }

      const countResult = await db
        .from(T.SOFT_BOUNCES)
        .select("id", { count: "exact", head: true })
        .eq("posthog_distinct_id", distinctId)
        .gte("bounced_at", sevenDaysAgo);

      if (countResult.error) {
        return err(toError("DATABASE_ERROR", "Failed to count soft bounces", { error: countResult.error.message }));
      }

      if ((countResult.count ?? 0) >= 3) {
        const update = await db
          .from(T.SUBSCRIPTIONS)
          .update({ status: "bounced", bounced_at: new Date().toISOString(), soft_bounced_at: new Date().toISOString() })
          .eq("email", normalized);

        if (update.error) {
          return err(toError("DATABASE_ERROR", "Failed to promote soft bounce", { error: update.error.message }));
        }
      } else {
        const softUpdate = await db
          .from(T.SUBSCRIPTIONS)
          .update({ status: "soft_bounced", soft_bounced_at: new Date().toISOString() })
          .eq("email", normalized);
        if (softUpdate.error) {
          console.warn("Failed to update subscription to soft_bounced", { email: normalized, error: softUpdate.error.message });
        }
      }

      return ok(undefined);
    },

    async listSubscriptions(filters): Promise<Result<{ items: SubscriptionRecord[]; total: number }, ModuleError>> {
      const limit = Math.min(Math.max(filters.limit ?? 20, 1), 100);
      const offset = Math.max(filters.offset ?? 0, 0);
      const to = offset + limit - 1;

      let query = db
        .from(T.SUBSCRIPTIONS)
        .select("id, email, status, posthog_distinct_id, created_at, updated_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(offset, to);

      if (filters.status) {
        query = query.eq("status", filters.status);
      }

      if (filters.search) {
        query = query.ilike("email", `%${filters.search}%`);
      }

      const result = await query;
      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to list subscriptions", { error: result.error.message }));
      }

      return ok({
        items: (result.data ?? []) as SubscriptionRecord[],
        total: result.count ?? 0
      });
    },

    async getStats(): Promise<Result<Record<SubscriptionStatus, number>, ModuleError>> {
      const statuses: SubscriptionStatus[] = ["subscribed", "unsubscribed", "bounced", "soft_bounced", "complained"];
      const stats: Record<SubscriptionStatus, number> = {
        subscribed: 0,
        unsubscribed: 0,
        bounced: 0,
        soft_bounced: 0,
        complained: 0
      };

      for (const status of statuses) {
        const result = await db
          .from(T.SUBSCRIPTIONS)
          .select("id", { count: "exact", head: true })
          .eq("status", status);

        if (result.error) {
          return err(toError("DATABASE_ERROR", "Failed to compute stats", { error: result.error.message, status }));
        }

        stats[status] = result.count ?? 0;
      }

      return ok(stats);
    }
  };
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { T } from "@/lib/db-schema";
import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type { PostHogClient } from "@/modules/posthog-client";
import type { SubscriptionManager } from "@/modules/subscription-manager";
import type { BroadcastManager, BroadcastRecord, BroadcastStatus, CreateBroadcastInput, UpdateBroadcastInput } from "./types";

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

export function createBroadcastManager(deps: {
  db: SupabaseClient;
  posthogClient: PostHogClient;
  subscriptionManager: SubscriptionManager;
}): BroadcastManager {
  async function getById(id: string): Promise<Result<BroadcastRecord, ModuleError>> {
    const result = await deps.db
      .from(T.BROADCASTS)
      .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at")
      .eq("id", id)
      .single();

    if (result.error || !result.data) {
      return err(toError("NOT_FOUND", "Broadcast not found", { id }));
    }

    return ok(result.data as BroadcastRecord);
  }

  return {
    async create(input: CreateBroadcastInput): Promise<Result<BroadcastRecord, ModuleError>> {
      if (!input.name || !input.subject || !input.cohortId) {
        return err(toError("VALIDATION_ERROR", "name, subject, and cohortId are required"));
      }

      const result = await deps.db
        .from(T.BROADCASTS)
        .insert({
          name: input.name,
          subject: input.subject,
          body_markdown: input.bodyMarkdown,
          cohort_id: input.cohortId,
          from_email: input.fromEmail ?? "",
          from_name: input.fromName ?? null,
          reply_to: input.replyTo ?? null,
          status: "draft"
        })
        .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at")
        .single();

      if (result.error || !result.data) {
        return err(toError("DATABASE_ERROR", "Failed to create broadcast", { error: result.error?.message }));
      }

      return ok(result.data as BroadcastRecord);
    },

    async get(id: string): Promise<Result<BroadcastRecord, ModuleError>> {
      return getById(id);
    },

    async update(id: string, input: UpdateBroadcastInput): Promise<Result<BroadcastRecord, ModuleError>> {
      const existing = await getById(id);
      if (!existing.ok) {
        return existing;
      }

      if (existing.value.status !== "draft") {
        return err(toError("INVALID_STATE", "Only draft broadcasts can be updated", { id, status: existing.value.status }));
      }

      const payload: Record<string, unknown> = {};
      if (input.name !== undefined) payload.name = input.name;
      if (input.subject !== undefined) payload.subject = input.subject;
      if (input.bodyMarkdown !== undefined) payload.body_markdown = input.bodyMarkdown;
      if (input.fromEmail !== undefined) payload.from_email = input.fromEmail;
      if (input.fromName !== undefined) payload.from_name = input.fromName;
      if (input.replyTo !== undefined) payload.reply_to = input.replyTo;

      const result = await deps.db
        .from(T.BROADCASTS)
        .update(payload)
        .eq("id", id)
        .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at")
        .single();

      if (result.error || !result.data) {
        return err(toError("DATABASE_ERROR", "Failed to update broadcast", { error: result.error?.message }));
      }

      return ok(result.data as BroadcastRecord);
    },

    async list(options): Promise<Result<{ items: BroadcastRecord[]; total: number }, ModuleError>> {
      const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
      const offset = Math.max(options?.offset ?? 0, 0);
      const to = offset + limit - 1;

      let query = deps.db
        .from(T.BROADCASTS)
        .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(offset, to);

      if (options?.status) {
        query = query.eq("status", options.status);
      }

      const result = await query;
      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to list broadcasts", { error: result.error.message }));
      }

      return ok({ items: (result.data ?? []) as BroadcastRecord[], total: result.count ?? 0 });
    },

    async delete(id: string): Promise<Result<void, ModuleError>> {
      const existing = await getById(id);
      if (!existing.ok) {
        return existing;
      }

      if (existing.value.status !== "draft") {
        return err(toError("INVALID_STATE", "Only draft broadcasts can be deleted", { id, status: existing.value.status }));
      }

      const result = await deps.db.from(T.BROADCASTS).delete().eq("id", id);
      if (result.error) {
        return err(toError("DATABASE_ERROR", "Failed to delete broadcast", { error: result.error.message }));
      }

      return ok(undefined);
    },

    async estimateRecipientCount(cohortId: string): Promise<Result<number, ModuleError>> {
      const emails: string[] = [];
      for await (const member of deps.posthogClient.getAllCohortMembers(cohortId)) {
        if (!member.ok) {
          return err(member.error);
        }

        const email = member.value.properties?.email as string | undefined;
        if (typeof email === "string" && email.length > 0) {
          emails.push(email);
        }
      }

      const filtered = await deps.subscriptionManager.filterSubscribed(emails);
      if (!filtered.ok) {
        return filtered;
      }

      return ok(filtered.value.length);
    },

    async getProgress(id: string): Promise<Result<{ processed: number; total: number; percent: number }, ModuleError>> {
      const result = await getById(id);
      if (!result.ok) {
        return result;
      }

      const processed = result.value.batches_completed;
      const total = result.value.total_batches || 0;
      const percent = total === 0 ? 0 : Math.round((processed / total) * 100);

      return ok({ processed, total, percent });
    },

    async markSending(id: string): Promise<Result<BroadcastRecord, ModuleError>> {
      const existing = await getById(id);
      if (!existing.ok) {
        return existing;
      }

      if (existing.value.status !== "draft") {
        return err(toError("INVALID_STATE", "Only draft broadcasts can be sent", { id, status: existing.value.status }));
      }

      const result = await deps.db
        .from(T.BROADCASTS)
        .update({ status: "sending" as BroadcastStatus })
        .eq("id", id)
        .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at")
        .single();

      if (result.error || !result.data) {
        return err(toError("DATABASE_ERROR", "Failed to transition broadcast to sending", { error: result.error?.message }));
      }

      return ok(result.data as BroadcastRecord);
    },

    async revertToDraft(id: string): Promise<Result<BroadcastRecord, ModuleError>> {
      const existing = await getById(id);
      if (!existing.ok) {
        return existing;
      }

      if (existing.value.status !== "sending") {
        return err(toError("INVALID_STATE", "Only sending broadcasts can be reverted to draft", { id, status: existing.value.status }));
      }

      const result = await deps.db
        .from(T.BROADCASTS)
        .update({ status: "draft" as BroadcastStatus })
        .eq("id", id)
        .select("id,name,subject,body_markdown,cohort_id,status,total_recipients,batches_completed,total_batches,stats_sent,stats_delivered,stats_opened,stats_clicked,stats_bounced,stats_complained,stats_failed,stats_skipped,created_at,updated_at")
        .single();

      if (result.error || !result.data) {
        return err(toError("DATABASE_ERROR", "Failed to revert broadcast to draft", { error: result.error?.message }));
      }

      return ok(result.data as BroadcastRecord);
    }
  };
}

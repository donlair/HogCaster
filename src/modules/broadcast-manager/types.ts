import type { ModuleError, Result } from "../../lib/result";

export type BroadcastStatus = "draft" | "sending" | "sent" | "failed" | "paused";

export interface BroadcastRecord {
  id: string;
  name: string;
  subject: string;
  body_markdown: string;
  cohort_id: string;
  status: BroadcastStatus;
  total_recipients: number | null;
  batches_completed: number;
  total_batches: number;
  stats_sent: number;
  stats_delivered: number;
  stats_opened: number;
  stats_clicked: number;
  stats_bounced: number;
  stats_complained: number;
  stats_failed: number;
  stats_skipped: number;
  created_at: string;
  updated_at: string;
}

export interface CreateBroadcastInput {
  name: string;
  subject: string;
  bodyMarkdown: string;
  cohortId: string;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
}

export interface UpdateBroadcastInput {
  name?: string;
  subject?: string;
  bodyMarkdown?: string;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
}

export interface BroadcastManager {
  create(input: CreateBroadcastInput): Promise<Result<BroadcastRecord, ModuleError>>;
  get(id: string): Promise<Result<BroadcastRecord, ModuleError>>;
  update(id: string, input: UpdateBroadcastInput): Promise<Result<BroadcastRecord, ModuleError>>;
  list(options?: { status?: BroadcastStatus; limit?: number; offset?: number }): Promise<Result<{ items: BroadcastRecord[]; total: number }, ModuleError>>;
  delete(id: string): Promise<Result<void, ModuleError>>;
  estimateRecipientCount(cohortId: string): Promise<Result<number, ModuleError>>;
  getProgress(id: string): Promise<Result<{ processed: number; total: number; percent: number }, ModuleError>>;
  markSending(id: string): Promise<Result<BroadcastRecord, ModuleError>>;
  revertToDraft(id: string): Promise<Result<BroadcastRecord, ModuleError>>;
}

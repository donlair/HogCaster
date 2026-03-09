import type { ModuleError, Result } from "../../lib/result";

export interface PostHogConnectionInput {
  instanceUrl: string;
  apiKey: string;
  projectApiKey: string;
  projectId: string;
}

export interface PostHogCohort {
  id: number;
  name: string;
  count: number | null;
  is_static: boolean;
  is_calculating: boolean;
  created_at: string;
  [key: string]: unknown;
}

export interface PostHogMember {
  uuid: string;
  distinct_ids: string[];
  properties: Record<string, unknown>;
  created_at: string;
  is_identified: boolean;
  [key: string]: unknown;
}

export interface PostHogCaptureEvent {
  event: string;
  distinctId: string;
  properties?: Record<string, unknown>;
  timestamp?: string;
}

export interface PostHogCaptureBatchInput {
  events: PostHogCaptureEvent[];
  historicalMigration?: boolean;
}

export interface PostHogClient {
  validateConnection(input: PostHogConnectionInput): Promise<Result<{ ok: true }, ModuleError>>;
  listCohorts(): Promise<Result<PostHogCohort[], ModuleError>>;
  getCohort(cohortId: string): Promise<Result<PostHogCohort, ModuleError>>;
  getCohortMembers(
    cohortId: string,
    offset?: number
  ): Promise<Result<{ results: PostHogMember[]; nextOffset: number | null }, ModuleError>>;
  getAllCohortMembers(cohortId: string): AsyncGenerator<Result<PostHogMember, ModuleError>>;
  capture(event: PostHogCaptureEvent): Promise<Result<{ ok: true }, ModuleError>>;
  captureBatch(input: PostHogCaptureBatchInput): Promise<Result<{ ok: true }, ModuleError>>;
}

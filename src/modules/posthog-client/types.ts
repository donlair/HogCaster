import type { ModuleError, Result } from "@/lib/result";

export interface PostHogConnectionInput {
  instanceUrl: string;
  apiKey: string;
  projectApiKey: string;
  projectId: string;
}

export interface PostHogCohort {
  id: string | number;
  name?: string;
  [key: string]: unknown;
}

export interface PostHogMember {
  distinct_id?: string;
  email?: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PostHogClient {
  validateConnection(input: PostHogConnectionInput): Promise<Result<{ ok: true }, ModuleError>>;
  listCohorts(): Promise<Result<PostHogCohort[], ModuleError>>;
  getCohort(cohortId: string): Promise<Result<PostHogCohort, ModuleError>>;
  getCohortMembers(
    cohortId: string,
    page?: number
  ): Promise<Result<{ results: PostHogMember[]; nextPage: number | null }, ModuleError>>;
  getAllCohortMembers(cohortId: string): AsyncGenerator<Result<PostHogMember, ModuleError>>;
}

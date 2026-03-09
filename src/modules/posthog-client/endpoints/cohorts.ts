import { err, ok, type ModuleError, type Result } from "../../../lib/result";
import { asModuleError, type PostHogHttpClient } from "../http";
import { parseNextOffset, parseNextPath, type PostHogApiList } from "../pagination";
import type {
  PostHogCohort,
  PostHogConnectionInput,
  PostHogMember
} from "../types";

interface CreateCohortsEndpointsInput {
  connection: PostHogConnectionInput;
  http: PostHogHttpClient;
}

export interface PostHogCohortsEndpoints {
  validateConnection(input: PostHogConnectionInput): Promise<Result<{ ok: true }, ModuleError>>;
  listCohorts(): Promise<Result<PostHogCohort[], ModuleError>>;
  getCohort(cohortId: string): Promise<Result<PostHogCohort, ModuleError>>;
  getCohortMembers(
    cohortId: string,
    offset?: number
  ): Promise<Result<{ results: PostHogMember[]; nextOffset: number | null }, ModuleError>>;
  getAllCohortMembers(cohortId: string): AsyncGenerator<Result<PostHogMember, ModuleError>>;
}

function cohortsPath(projectId: string, suffix = ""): string {
  return `/api/projects/${projectId}/cohorts${suffix}`;
}

export function createCohortsEndpoints(input: CreateCohortsEndpointsInput): PostHogCohortsEndpoints {
  const { connection, http } = input;

  const endpoints: PostHogCohortsEndpoints = {
    async validateConnection(
      connectionInput: PostHogConnectionInput
    ): Promise<Result<{ ok: true }, ModuleError>> {
      const result = await http.getJson<PostHogApiList<PostHogCohort>>(
        `${cohortsPath(connectionInput.projectId)}?limit=1`
      );
      if (!result.ok) {
        return result;
      }

      return ok({ ok: true });
    },

    async listCohorts(): Promise<Result<PostHogCohort[], ModuleError>> {
      const result = await http.getJson<PostHogApiList<PostHogCohort>>(
        `${cohortsPath(connection.projectId)}?limit=100`
      );
      if (!result.ok) {
        return result;
      }

      return ok(result.value.results ?? []);
    },

    async getCohort(cohortId: string): Promise<Result<PostHogCohort, ModuleError>> {
      const cohorts = await endpoints.listCohorts();
      if (!cohorts.ok) {
        return cohorts;
      }

      const cohort = cohorts.value.find((item) => String(item.id) === cohortId);
      if (!cohort) {
        return err(
          asModuleError("NOT_FOUND", "Cohort not found", {
            cohortId
          })
        );
      }

      return ok(cohort);
    },

    async getCohortMembers(
      cohortId: string,
      offset = 0
    ): Promise<Result<{ results: PostHogMember[]; nextOffset: number | null }, ModuleError>> {
      const result = await http.getJson<PostHogApiList<PostHogMember>>(
        `${cohortsPath(connection.projectId, `/${cohortId}/persons`)}?limit=100&offset=${offset}`
      );
      if (!result.ok) {
        return result;
      }

      return ok({
        results: result.value.results ?? [],
        nextOffset: parseNextOffset(result.value.next)
      });
    },

    async *getAllCohortMembers(
      cohortId: string
    ): AsyncGenerator<Result<PostHogMember, ModuleError>> {
      let path: string | null = `${cohortsPath(connection.projectId, `/${cohortId}/persons`)}?limit=100&offset=0`;

      while (path !== null) {
        const pageResult = await http.getJson<PostHogApiList<PostHogMember>>(path);
        if (!pageResult.ok) {
          yield pageResult;
          return;
        }

        for (const member of pageResult.value.results ?? []) {
          yield ok(member);
        }

        path = parseNextPath(pageResult.value.next);
      }
    }
  };

  return endpoints;
}

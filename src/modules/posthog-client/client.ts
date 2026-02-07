import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type {
  PostHogClient,
  PostHogCohort,
  PostHogConnectionInput,
  PostHogMember
} from "./types";

function joinUrl(base: string, path: string): string {
  const normalizedBase = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${normalizedBase}${path}`;
}

function asModuleError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

interface PostHogApiList<T> {
  results?: T[];
  next?: string | null;
}

export function createPostHogClient(connection: PostHogConnectionInput): PostHogClient {
  async function request<T>(path: string): Promise<Result<T, ModuleError>> {
    try {
      const response = await fetch(joinUrl(connection.instanceUrl, path), {
        headers: {
          Authorization: `Bearer ${connection.apiKey}`,
          "Content-Type": "application/json"
        }
      });

      if (!response.ok) {
        return err(
          asModuleError("POSTHOG_HTTP_ERROR", `PostHog request failed (${response.status})`, {
            status: response.status,
            path
          })
        );
      }

      const data = (await response.json()) as T;
      return ok(data);
    } catch (error) {
      return err(
        asModuleError("NETWORK_ERROR", "Failed to reach PostHog", {
          error: String(error),
          path
        })
      );
    }
  }

  function parseNextPage(next: string | null | undefined): number | null {
    if (!next) {
      return null;
    }

    try {
      const url = new URL(next);
      const page = Number(url.searchParams.get("page") ?? "");
      return Number.isFinite(page) ? page : null;
    } catch (error) {
      console.warn("Failed to parse PostHog pagination URL", { next, error: String(error) });
      return null;
    }
  }

  return {
    async validateConnection(input): Promise<Result<{ ok: true }, ModuleError>> {
      const result = await request<PostHogApiList<PostHogCohort>>(
        `/api/environments/${input.projectId}/cohorts?limit=1`
      );
      if (!result.ok) {
        return result;
      }

      return ok({ ok: true });
    },

    async listCohorts(): Promise<Result<PostHogCohort[], ModuleError>> {
      const result = await request<PostHogApiList<PostHogCohort>>(
        `/api/environments/${connection.projectId}/cohorts?limit=100`
      );
      if (!result.ok) {
        return result;
      }

      return ok(result.value.results ?? []);
    },

    async getCohort(cohortId: string): Promise<Result<PostHogCohort, ModuleError>> {
      const cohorts = await this.listCohorts();
      if (!cohorts.ok) {
        return cohorts;
      }

      const cohort = cohorts.value.find((item) => String(item.id) === cohortId);
      if (!cohort) {
        return err(asModuleError("NOT_FOUND", "Cohort not found", { cohortId }));
      }

      return ok(cohort);
    },

    async getCohortMembers(
      cohortId: string,
      page = 1
    ): Promise<Result<{ results: PostHogMember[]; nextPage: number | null }, ModuleError>> {
      const result = await request<PostHogApiList<PostHogMember>>(
        `/api/projects/${connection.projectId}/cohorts/${cohortId}/persons?page=${page}`
      );
      if (!result.ok) {
        return result;
      }

      return ok({
        results: result.value.results ?? [],
        nextPage: parseNextPage(result.value.next)
      });
    },

    async *getAllCohortMembers(cohortId: string): AsyncGenerator<Result<PostHogMember, ModuleError>> {
      let page: number | null = 1;

      while (page !== null) {
        const pageResult = await this.getCohortMembers(cohortId, page);
        if (!pageResult.ok) {
          yield pageResult;
          return;
        }

        for (const member of pageResult.value.results) {
          yield ok(member);
        }

        page = pageResult.value.nextPage;
      }
    }
  };
}

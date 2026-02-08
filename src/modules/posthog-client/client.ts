import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type {
	PostHogClient,
	PostHogCohort,
	PostHogConnectionInput,
	PostHogMember,
} from "./types";

function joinUrl(base: string, path: string): string {
	const normalizedBase = base.endsWith("/") ? base.slice(0, -1) : base;
	return `${normalizedBase}${path}`;
}

function asModuleError(
	code: string,
	message: string,
	context?: Record<string, unknown>,
): ModuleError {
	return { code, message, context };
}

interface PostHogApiList<T> {
	results?: T[];
	next?: string | null;
}

function parseNextOffset(next: string | null | undefined): number | null {
	if (!next) {
		return null;
	}

	try {
		const url = new URL(next);
		const offset = url.searchParams.get("offset");
		if (offset === null) {
			return null;
		}
		const parsed = Number(offset);
		return Number.isFinite(parsed) ? parsed : null;
	} catch (error) {
		console.warn("Failed to parse PostHog pagination URL", {
			next,
			error: String(error),
		});
		return null;
	}
}

export function createPostHogClient(
	connection: PostHogConnectionInput,
): PostHogClient {
	async function request<T>(
		path: string,
	): Promise<Result<T, ModuleError>> {
		try {
			const response = await fetch(
				joinUrl(connection.instanceUrl, path),
				{
					headers: {
						Authorization: `Bearer ${connection.apiKey}`,
						"Content-Type": "application/json",
					},
				},
			);

			if (!response.ok) {
				return err(
					asModuleError(
						"POSTHOG_HTTP_ERROR",
						`PostHog request failed (${response.status})`,
						{
							status: response.status,
							path,
						},
					),
				);
			}

			const data = (await response.json()) as T;
			return ok(data);
		} catch (error) {
			return err(
				asModuleError("NETWORK_ERROR", "Failed to reach PostHog", {
					error: String(error),
					path,
				}),
			);
		}
	}

	return {
		async validateConnection(
			input,
		): Promise<Result<{ ok: true }, ModuleError>> {
			const result = await request<PostHogApiList<PostHogCohort>>(
				`/api/projects/${input.projectId}/cohorts?limit=1`,
			);
			if (!result.ok) {
				return result;
			}

			return ok({ ok: true });
		},

		async listCohorts(): Promise<Result<PostHogCohort[], ModuleError>> {
			const result = await request<PostHogApiList<PostHogCohort>>(
				`/api/projects/${connection.projectId}/cohorts?limit=100`,
			);
			if (!result.ok) {
				return result;
			}

			return ok(result.value.results ?? []);
		},

		async getCohort(
			cohortId: string,
		): Promise<Result<PostHogCohort, ModuleError>> {
			const cohorts = await this.listCohorts();
			if (!cohorts.ok) {
				return cohorts;
			}

			const cohort = cohorts.value.find(
				(item) => String(item.id) === cohortId,
			);
			if (!cohort) {
				return err(
					asModuleError("NOT_FOUND", "Cohort not found", {
						cohortId,
					}),
				);
			}

			return ok(cohort);
		},

		async getCohortMembers(
			cohortId: string,
			offset = 0,
		): Promise<
			Result<
				{ results: PostHogMember[]; nextOffset: number | null },
				ModuleError
			>
		> {
			const result = await request<PostHogApiList<PostHogMember>>(
				`/api/projects/${connection.projectId}/cohorts/${cohortId}/persons?limit=100&offset=${offset}`,
			);
			if (!result.ok) {
				return result;
			}

			return ok({
				results: result.value.results ?? [],
				nextOffset: parseNextOffset(result.value.next),
			});
		},

		async *getAllCohortMembers(
			cohortId: string,
		): AsyncGenerator<Result<PostHogMember, ModuleError>> {
			let offset: number | null = 0;

			while (offset !== null) {
				const pageResult = await this.getCohortMembers(
					cohortId,
					offset,
				);
				if (!pageResult.ok) {
					yield pageResult;
					return;
				}

				for (const member of pageResult.value.results) {
					yield ok(member);
				}

				offset = pageResult.value.nextOffset;
			}
		},
	};
}

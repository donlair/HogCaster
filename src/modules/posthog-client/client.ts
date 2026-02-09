import { createCohortsEndpoints } from "./endpoints/cohorts";
import { createPostHogHttp } from "./http";
import type { PostHogClient, PostHogConnectionInput } from "./types";

export function createPostHogClient(
  connection: PostHogConnectionInput
): PostHogClient {
  const http = createPostHogHttp(connection);
  const cohorts = createCohortsEndpoints({ connection, http });

  return {
    validateConnection: cohorts.validateConnection,
    listCohorts: cohorts.listCohorts,
    getCohort: cohorts.getCohort,
    getCohortMembers: cohorts.getCohortMembers,
    getAllCohortMembers: cohorts.getAllCohortMembers
  };
}

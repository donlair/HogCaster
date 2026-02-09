import { createCaptureEndpoints } from "./endpoints/capture";
import { createCohortsEndpoints } from "./endpoints/cohorts";
import { createPostHogCaptureHttp, createPostHogHttp } from "./http";
import type { PostHogClient, PostHogConnectionInput } from "./types";

export function createPostHogClient(
  connection: PostHogConnectionInput
): PostHogClient {
  const http = createPostHogHttp(connection);
  const captureHttp = createPostHogCaptureHttp(connection);
  const cohorts = createCohortsEndpoints({ connection, http });
  const capture = createCaptureEndpoints({ captureHttp });

  return {
    validateConnection: cohorts.validateConnection,
    listCohorts: cohorts.listCohorts,
    getCohort: cohorts.getCohort,
    getCohortMembers: cohorts.getCohortMembers,
    getAllCohortMembers: cohorts.getAllCohortMembers,
    capture: capture.capture,
    captureBatch: capture.captureBatch
  };
}

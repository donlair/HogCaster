import { err, ok, type ModuleError, type Result } from "../../../lib/result";
import { asModuleError, type PostHogCaptureHttpClient } from "../http";
import type { PostHogCaptureBatchInput, PostHogCaptureEvent } from "../types";

interface CreateCaptureEndpointsInput {
  captureHttp: PostHogCaptureHttpClient;
}

export interface PostHogCaptureEndpoints {
  capture(event: PostHogCaptureEvent): Promise<Result<{ ok: true }, ModuleError>>;
  captureBatch(input: PostHogCaptureBatchInput): Promise<Result<{ ok: true }, ModuleError>>;
}

function validateEvent(event: PostHogCaptureEvent): ModuleError | null {
  if (!event.event.trim()) {
    return asModuleError("VALIDATION_ERROR", "PostHog event name is required");
  }

  if (!event.distinctId.trim()) {
    return asModuleError("VALIDATION_ERROR", "PostHog distinctId is required");
  }

  return null;
}

function toCapturePayload(event: PostHogCaptureEvent): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    event: event.event,
    distinct_id: event.distinctId
  };

  if (event.properties) {
    payload.properties = event.properties;
  }
  if (event.timestamp) {
    payload.timestamp = event.timestamp;
  }

  return payload;
}

export function createCaptureEndpoints(input: CreateCaptureEndpointsInput): PostHogCaptureEndpoints {
  const { captureHttp } = input;

  return {
    async capture(event: PostHogCaptureEvent): Promise<Result<{ ok: true }, ModuleError>> {
      const validationError = validateEvent(event);
      if (validationError) {
        return err(validationError);
      }

      return captureHttp.postJson("/capture", toCapturePayload(event));
    },

    async captureBatch(
      batch: PostHogCaptureBatchInput
    ): Promise<Result<{ ok: true }, ModuleError>> {
      if (batch.events.length === 0) {
        return err(asModuleError("VALIDATION_ERROR", "PostHog batch must include at least one event"));
      }

      if (batch.events.length > 1000) {
        return err(asModuleError("VALIDATION_ERROR", "PostHog batch limit is 1000 events"));
      }

      for (const event of batch.events) {
        const validationError = validateEvent(event);
        if (validationError) {
          return err(validationError);
        }
      }

      const payload: Record<string, unknown> = {
        batch: batch.events.map(toCapturePayload)
      };
      if (batch.historicalMigration !== undefined) {
        payload.historical_migration = batch.historicalMigration;
      }

      return captureHttp.postJson("/batch", payload);
    }
  };
}

import type { ModuleError, Result } from "../../lib/result";
import { createPostHogClient } from "./client";
import type { PostHogConnectionInput } from "./types";

export async function validatePostHogConnection(
  input: PostHogConnectionInput
): Promise<Result<{ ok: true }, ModuleError>> {
  const client = createPostHogClient(input);
  return client.validateConnection(input);
}

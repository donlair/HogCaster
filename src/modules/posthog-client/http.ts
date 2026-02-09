import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type { PostHogConnectionInput } from "./types";

export function joinUrl(base: string, path: string): string {
  const normalizedBase = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${normalizedBase}${path}`;
}

export function asModuleError(
  code: string,
  message: string,
  context?: Record<string, unknown>
): ModuleError {
  return { code, message, context };
}

function isAbsoluteUrl(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

export interface PostHogHttpClient {
  getJson<T>(pathOrUrl: string): Promise<Result<T, ModuleError>>;
}

export function createPostHogHttp(connection: PostHogConnectionInput): PostHogHttpClient {
  return {
    async getJson<T>(pathOrUrl: string): Promise<Result<T, ModuleError>> {
      try {
        const target = isAbsoluteUrl(pathOrUrl)
          ? pathOrUrl
          : joinUrl(connection.instanceUrl, pathOrUrl);
        const response = await fetch(target, {
          headers: {
            Authorization: `Bearer ${connection.apiKey}`,
            "Content-Type": "application/json"
          }
        });

        if (!response.ok) {
          return err(
            asModuleError(
              "POSTHOG_HTTP_ERROR",
              `PostHog request failed (${response.status})`,
              {
                status: response.status,
                path: pathOrUrl
              }
            )
          );
        }

        const data = (await response.json()) as T;
        return ok(data);
      } catch (error) {
        return err(
          asModuleError("NETWORK_ERROR", "Failed to reach PostHog", {
            error: String(error),
            path: pathOrUrl
          })
        );
      }
    }
  };
}

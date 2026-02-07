import { err, ok, type ModuleError, type Result } from "@/lib/result";
import type {
  ResendBatchSendInput,
  ResendClient,
  ResendConnectionInput,
  ResendSendInput
} from "./types";

const RESEND_BASE_URL = "https://api.resend.com";

function asModuleError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

interface ResendErrorBody {
  name?: string;
  message?: string;
}

function mapHttpErrorCode(status: number, body: ResendErrorBody): string {
  const name = typeof body.name === "string" ? body.name : "";

  if (status === 429) {
    return "RATE_LIMITED";
  }

  if (name === "invalid_idempotency_key") {
    return "IDEMPOTENCY_KEY_INVALID";
  }

  if (name === "invalid_idempotent_request") {
    return "IDEMPOTENT_REQUEST_MISMATCH";
  }

  if (name === "concurrent_idempotent_requests") {
    return "CONCURRENT_IDEMPOTENT_REQUEST";
  }

  return "RESEND_HTTP_ERROR";
}

export function createResendClient(connection: ResendConnectionInput): ResendClient {
  async function request<T>(
    path: string,
    init: RequestInit = {},
    extraHeaders: Record<string, string> = {}
  ): Promise<Result<T, ModuleError>> {
    try {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${connection.apiKey}`);
      headers.set("Content-Type", "application/json");

      for (const [key, value] of Object.entries(extraHeaders)) {
        headers.set(key, value);
      }

      const response = await fetch(`${RESEND_BASE_URL}${path}`, {
        ...init,
        headers
      });

      if (!response.ok) {
        let body: ResendErrorBody = {};
        try {
          body = (await response.json()) as ResendErrorBody;
        } catch (parseError) {
          console.warn("Failed to parse Resend error response body", { status: response.status, path, error: String(parseError) });
          body = {};
        }

        const code = mapHttpErrorCode(response.status, body);
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : null;
        return err(
          asModuleError(code, body.message ?? `Resend request failed (${response.status})`, {
            status: response.status,
            path,
            providerCode: body.name ?? null,
            retryAfter: Number.isFinite(retryAfter) ? retryAfter : null
          })
        );
      }

      const data = (await response.json()) as T;
      return ok(data);
    } catch (error) {
      return err(
        asModuleError("NETWORK_ERROR", "Failed to reach Resend", {
          error: String(error),
          path
        })
      );
    }
  }

  return {
    async validateConnection(): Promise<Result<{ ok: true }, ModuleError>> {
      const result = await request<{ data: unknown[] }>("/domains");
      if (!result.ok) {
        return result;
      }

      return ok({ ok: true });
    },

    async listDomains(): Promise<Result<unknown[], ModuleError>> {
      const result = await request<{ data?: unknown[] }>("/domains");
      if (!result.ok) {
        return result;
      }

      return ok(result.value.data ?? []);
    },

    async send(input: ResendSendInput): Promise<Result<{ id: string }, ModuleError>> {
      return request<{ id: string }>("/emails", {
        method: "POST",
        body: JSON.stringify(input)
      });
    },

    async sendBatch(input: ResendBatchSendInput): Promise<Result<{ data: Array<{ id: string }> }, ModuleError>> {
      if (input.emails.length > 100) {
        return err(asModuleError("VALIDATION_ERROR", "Resend batch limit is 100 emails"));
      }

      const extraHeaders: Record<string, string> = {};
      if (input.idempotencyKey) {
        extraHeaders["Idempotency-Key"] = input.idempotencyKey;
      }

      return request<{ data: Array<{ id: string }> }>(
        "/emails/batch",
        {
          method: "POST",
          body: JSON.stringify({ emails: input.emails })
        },
        extraHeaders
      );
    }
  };
}

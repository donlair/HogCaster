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
        const code = response.status === 429 ? "RATE_LIMITED" : "RESEND_HTTP_ERROR";
        return err(
          asModuleError(code, `Resend request failed (${response.status})`, {
            status: response.status,
            path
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

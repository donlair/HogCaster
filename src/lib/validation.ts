import type { z } from "zod";
import { json } from "@/lib/http";

export async function parseJsonWithSchema<T>(
  request: Request,
  schema: z.ZodSchema<T>
): Promise<{ ok: true; value: T } | { ok: false; response: Response }> {
  let payload: unknown;

  try {
    payload = await request.json();
  } catch {
    return {
      ok: false,
      response: json({
        error: {
          code: "INVALID_PAYLOAD",
          message: "Invalid JSON body"
        }
      }, { status: 400 })
    };
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return {
      ok: false,
      response: json({
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed",
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message
          }))
        }
      }, { status: 422 })
    };
  }

  return { ok: true, value: parsed.data };
}

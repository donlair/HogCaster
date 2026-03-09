import { json } from "../../lib/http";
import { parseJsonWithSchema } from "../../lib/validation";
import type { BroadcastManager, BroadcastStatus } from "../../modules/broadcast-manager";
import type { CompliancePreflight } from "../../modules/compliance-preflight";
import { renderEmail } from "../../modules/email-renderer";
import { createBroadcastSchema, updateBroadcastSchema } from "../../routes/schemas";

interface BroadcastHandlersDeps {
  manager: BroadcastManager;
  compliancePreflight?: CompliancePreflight;
  enqueueSendEvent?: (broadcastId: string) => Promise<void>;
}

function parseNumber(value: string | null, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function createBroadcastHandlers(deps: BroadcastHandlersDeps) {
  return {
    list: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const status = (url.searchParams.get("status") ?? undefined) as BroadcastStatus | undefined;
      const limit = parseNumber(url.searchParams.get("limit"), 20);
      const offset = parseNumber(url.searchParams.get("offset"), 0);

      const result = await deps.manager.list({ status, limit, offset });
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 500 });
      }

      return json({
        data: result.value.items,
        pagination: {
          total: result.value.total,
          limit,
          offset,
          hasMore: offset + limit < result.value.total
        }
      });
    },

    get: async (_request: Request, id: string): Promise<Response> => {
      const result = await deps.manager.get(id);
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 404 });
      }

      return json({ data: result.value });
    },

    create: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, createBroadcastSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const result = await deps.manager.create(payload);
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 400 });
      }

      return json({ data: result.value }, { status: 201 });
    },

    update: async (request: Request, id: string): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, updateBroadcastSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const result = await deps.manager.update(id, payload);
      if (!result.ok) {
        const status = result.error.code === "INVALID_STATE" ? 409 : 400;
        return json({ error: result.error.message }, { status });
      }

      return json({ data: result.value });
    },

    remove: async (_request: Request, id: string): Promise<Response> => {
      const result = await deps.manager.delete(id);
      if (!result.ok) {
        const status = result.error.code === "INVALID_STATE" ? 409 : 404;
        return json({ error: result.error.message }, { status });
      }

      return new Response(null, { status: 204 });
    },

    preview: async (_request: Request, id: string): Promise<Response> => {
      const result = await deps.manager.get(id);
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 404 });
      }

      const rendered = renderEmail(
        {
          subject: result.value.subject,
          bodyMarkdown: result.value.body_markdown
        },
        {
          email: "preview@example.com",
          unsubscribeUrl: "https://app.example.com/unsubscribe/preview",
          variables: {
            first_name: "Preview",
            email: "preview@example.com"
          }
        }
      );

      return json({
        data: {
          subject: rendered.subject,
          html: rendered.html
        }
      });
    },

    stats: async (_request: Request, id: string): Promise<Response> => {
      const result = await deps.manager.get(id);
      if (!result.ok) {
        return json({ error: result.error.message }, { status: 404 });
      }

      return json({
        data: {
          sent: result.value.stats_sent,
          delivered: result.value.stats_delivered,
          opened: result.value.stats_opened,
          clicked: result.value.stats_clicked,
          bounced: result.value.stats_bounced,
          complained: result.value.stats_complained,
          failed: result.value.stats_failed,
          skipped: result.value.stats_skipped
        }
      });
    },

    preflight: async (_request: Request, id: string): Promise<Response> => {
      if (!deps.compliancePreflight) {
        return json(
          { error: "Compliance preflight is not configured" },
          { status: 500 }
        );
      }

      const preflight = await deps.compliancePreflight.run(id);
      if (!preflight.ok) {
        const status =
          preflight.error.code === "NOT_FOUND"
            ? 404
            : preflight.error.code === "RESEND_VALIDATION_FAILED" ||
                preflight.error.code === "SECRET_READ_FAILED"
              ? 502
              : 500;
        return json({ error: preflight.error.message }, { status });
      }

      if (!preflight.value.passed) {
        return json(
          { error: "Preflight failed", checks: preflight.value.checks },
          { status: 422 }
        );
      }

      return json({ data: preflight.value });
    },

    send: async (_request: Request, id: string): Promise<Response> => {
      if (!deps.compliancePreflight) {
        return json(
          { error: "Compliance preflight is not configured" },
          { status: 500 }
        );
      }

      const preflight = await deps.compliancePreflight.run(id);
      if (!preflight.ok) {
        const status =
          preflight.error.code === "NOT_FOUND"
            ? 404
            : preflight.error.code === "RESEND_VALIDATION_FAILED" ||
                preflight.error.code === "SECRET_READ_FAILED"
              ? 502
              : 500;
        return json({ error: preflight.error.message }, { status });
      }

      if (!preflight.value.passed) {
        return json(
          { error: "Preflight failed", checks: preflight.value.checks },
          { status: 422 }
        );
      }

      const result = await deps.manager.markSending(id);
      if (!result.ok) {
        const status = result.error.code === "INVALID_STATE" ? 409 : 404;
        return json({ error: result.error.message }, { status });
      }

      if (deps.enqueueSendEvent) {
        try {
          await deps.enqueueSendEvent(result.value.id);
        } catch (error) {
          let rolledBack = false;
          const rollback = await deps.manager.revertToDraft(result.value.id);
          if (rollback.ok) {
            rolledBack = true;
          }
          return json(
            { error: "Failed to enqueue broadcast send", details: String(error), rolledBack },
            { status: 502 }
          );
        }
      }

      return json({ data: { id: result.value.id, status: result.value.status } }, { status: 202 });
    },

    resetToDraft: async (_request: Request, id: string): Promise<Response> => {
      const result = await deps.manager.revertToDraft(id);
      if (!result.ok) {
        const status = result.error.code === "INVALID_STATE" ? 409 : result.error.code === "NOT_FOUND" ? 404 : 500;
        return json({ error: result.error.message }, { status });
      }

      return json({ data: { id: result.value.id, status: result.value.status } });
    }
  };
}

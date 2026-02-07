import type { SupabaseClient } from "@supabase/supabase-js";
import { json } from "@/lib/http";
import { parseJsonWithSchema } from "@/lib/validation";
import { createPostHogClient } from "@/modules/posthog-client";
import { createResendClient } from "@/modules/resend-client";
import type { SecretProvider } from "@/modules/secrets";
import { posthogConnectionSchema, resendConnectionSchema } from "@/routes/schemas";

interface ConnectionHandlersDeps {
  db: SupabaseClient;
  secretProvider: SecretProvider;
}

export function createConnectionHandlers(deps: ConnectionHandlersDeps) {
  return {
    status: async (): Promise<Response> => {
      const [posthogResult, resendResult] = await Promise.all([
        deps.db
          .from("posthog_connections")
          .select("instance_url, project_id")
          .eq("singleton", true)
          .maybeSingle(),
        deps.db
          .from("resend_connections")
          .select("from_email, from_name")
          .eq("singleton", true)
          .maybeSingle()
      ]);

      if (posthogResult.error || resendResult.error) {
        return json({ error: "Failed to load connection status" }, { status: 500 });
      }

      const posthog = posthogResult.data;
      const resend = resendResult.data;

      return json({
        data: {
          posthog: {
            connected: Boolean(posthog),
            instanceUrl: posthog?.instance_url ?? null,
            projectId: posthog?.project_id ?? null
          },
          resend: {
            connected: Boolean(resend),
            fromEmail: resend?.from_email ?? null,
            fromName: resend?.from_name ?? null
          }
        }
      });
    },

    upsertPosthog: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, posthogConnectionSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const posthog = createPostHogClient({
        instanceUrl: payload.instanceUrl,
        apiKey: payload.apiKey,
        projectApiKey: payload.projectApiKey,
        projectId: payload.projectId
      });

      const validation = await posthog.validateConnection({
        instanceUrl: payload.instanceUrl,
        apiKey: payload.apiKey,
        projectApiKey: payload.projectApiKey,
        projectId: payload.projectId
      });
      if (!validation.ok) {
        return json({ error: "PostHog validation failed", details: validation.error }, { status: 502 });
      }

      const readSecret = await deps.secretProvider.upsertSecret({
        name: "posthog_api_key",
        value: payload.apiKey,
        description: "PostHog read API key"
      });
      if (!readSecret.ok) {
        return json({ error: "Failed to persist PostHog API key", details: readSecret.error }, { status: 500 });
      }

      const writeSecret = await deps.secretProvider.upsertSecret({
        name: "posthog_project_api_key",
        value: payload.projectApiKey,
        description: "PostHog project API key"
      });
      if (!writeSecret.ok) {
        return json({ error: "Failed to persist PostHog project API key", details: writeSecret.error }, { status: 500 });
      }

      const result = await deps.db.from("posthog_connections").upsert(
        {
          singleton: true,
          instance_url: payload.instanceUrl,
          project_id: payload.projectId,
          api_key_secret_id: readSecret.value.id,
          project_api_key_secret_id: writeSecret.value.id
        },
        { onConflict: "singleton" }
      );

      if (result.error) {
        return json({ error: "Failed to save PostHog connection" }, { status: 500 });
      }

      return json({
        data: {
          connected: true,
          instanceUrl: payload.instanceUrl,
          projectId: payload.projectId
        }
      });
    },

    deletePosthog: async (): Promise<Response> => {
      const result = await deps.db.from("posthog_connections").delete().eq("singleton", true);
      if (result.error) {
        return json({ error: "Failed to delete PostHog connection" }, { status: 500 });
      }

      return new Response(null, { status: 204 });
    },

    upsertResend: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, resendConnectionSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const resend = createResendClient({ apiKey: payload.apiKey });
      const validation = await resend.validateConnection({ apiKey: payload.apiKey });
      if (!validation.ok) {
        return json({ error: "Resend validation failed", details: validation.error }, { status: 502 });
      }

      const secret = await deps.secretProvider.upsertSecret({
        name: "resend_api_key",
        value: payload.apiKey,
        description: "Resend API key"
      });
      if (!secret.ok) {
        return json({ error: "Failed to persist Resend API key", details: secret.error }, { status: 500 });
      }

      const result = await deps.db.from("resend_connections").upsert(
        {
          singleton: true,
          api_key_secret_id: secret.value.id,
          from_email: payload.fromEmail,
          from_name: payload.fromName ?? null
        },
        { onConflict: "singleton" }
      );

      if (result.error) {
        return json({ error: "Failed to save Resend connection" }, { status: 500 });
      }

      return json({
        data: {
          connected: true,
          fromEmail: payload.fromEmail,
          fromName: payload.fromName ?? null
        }
      });
    },

    deleteResend: async (): Promise<Response> => {
      const result = await deps.db.from("resend_connections").delete().eq("singleton", true);
      if (result.error) {
        return json({ error: "Failed to delete Resend connection" }, { status: 500 });
      }

      return new Response(null, { status: 204 });
    }
  };
}

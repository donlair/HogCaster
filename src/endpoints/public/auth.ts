import type { SupabaseClient } from "@supabase/supabase-js";
import { json } from "../../lib/http";
import { T } from "../../lib/db-schema";
import { parseJsonWithSchema } from "../../lib/validation";
import { loginSchema, resetPasswordSchema, signupSchema } from "../../routes/schemas";

interface AuthHandlersDeps {
  db: SupabaseClient;
  authClient: SupabaseClient;
}

export function createAuthHandlers(deps: AuthHandlersDeps) {
  return {
    signup: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, signupSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const created = await deps.db.auth.admin.createUser({
        email: payload.email,
        password: payload.password,
        email_confirm: true
      });

      if (created.error || !created.data.user) {
        return json({ error: created.error?.message ?? "Failed to create user" }, { status: 400 });
      }

      const adminInsert = await deps.db
        .from(T.ADMIN_CONFIG)
        .insert({ id: true, admin_user_id: created.data.user.id });

      if (adminInsert.error) {
        await deps.db.auth.admin.deleteUser(created.data.user.id);

        const status = adminInsert.error.code === "23505" ? 409 : 500;
        return json(
          {
            error:
              status === 409
                ? "Admin already exists"
                : "Failed to initialize admin configuration"
          },
          { status }
        );
      }

      return json({ data: { userId: created.data.user.id } }, { status: 201 });
    },

    login: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, loginSchema);
      if (!parsed.ok) {
        return parsed.response;
      }
      const payload = parsed.value;

      const result = await deps.authClient.auth.signInWithPassword({
        email: payload.email,
        password: payload.password
      });

      if (result.error || !result.data.session) {
        return json({ error: result.error?.message ?? "Invalid credentials" }, { status: 401 });
      }

      const [posthogResult, resendResult] = await Promise.all([
        deps.db
          .from(T.POSTHOG_CONNECTIONS)
          .select("singleton")
          .eq("singleton", true)
          .maybeSingle(),
        deps.db
          .from(T.RESEND_CONNECTIONS)
          .select("singleton")
          .eq("singleton", true)
          .maybeSingle(),
      ]);

      const bothConfigured =
        Boolean(posthogResult.data) && Boolean(resendResult.data);
      const redirectTo = bothConfigured ? "/broadcasts" : "/setup";

      const headers = new Headers({
        "set-cookie": `sb-access-token=${encodeURIComponent(result.data.session.access_token)}; HttpOnly; Path=/; SameSite=Lax`,
        "content-type": "application/json; charset=utf-8"
      });

      return new Response(
        JSON.stringify({ data: { accessToken: result.data.session.access_token, redirectTo } }),
        {
          status: 200,
          headers
        }
      );
    },

    logout: async (_request: Request): Promise<Response> => {
      await deps.authClient.auth.signOut();

      const headers = new Headers({
        "set-cookie": "sb-access-token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
        location: "/login",
      });

      return new Response(null, { status: 302, headers });
    },

    resetPassword: async (request: Request): Promise<Response> => {
      const parsed = await parseJsonWithSchema(request, resetPasswordSchema);
      if (!parsed.ok) {
        // Keep enumeration-safe behavior: return 200 even on malformed input.
        return json({ data: { ok: true } }, { status: 200 });
      }
      const payload = parsed.value;

      if (payload?.email) {
        await deps.authClient.auth.resetPasswordForEmail(payload.email);
      }

      // Always 200 to avoid account enumeration.
      return json({ data: { ok: true } }, { status: 200 });
    }
  };
}

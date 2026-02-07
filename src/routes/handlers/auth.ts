import type { SupabaseClient } from "@supabase/supabase-js";
import { json } from "@/lib/http";

interface SignupPayload {
  email: string;
  password: string;
}

interface LoginPayload {
  email: string;
  password: string;
}

interface ResetPasswordPayload {
  email: string;
}

interface AuthHandlersDeps {
  db: SupabaseClient;
  authClient: SupabaseClient;
}

function badRequest(message: string): Response {
  return json({ error: message }, { status: 400 });
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export function createAuthHandlers(deps: AuthHandlersDeps) {
  return {
    signup: async (request: Request): Promise<Response> => {
      const payload = await readJson<SignupPayload>(request);
      if (!payload?.email || !payload?.password) {
        return badRequest("email and password are required");
      }

      const created = await deps.db.auth.admin.createUser({
        email: payload.email,
        password: payload.password,
        email_confirm: true
      });

      if (created.error || !created.data.user) {
        return json({ error: created.error?.message ?? "Failed to create user" }, { status: 400 });
      }

      const adminInsert = await deps.db
        .from("admin_config")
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
      const payload = await readJson<LoginPayload>(request);
      if (!payload?.email || !payload?.password) {
        return badRequest("email and password are required");
      }

      const result = await deps.authClient.auth.signInWithPassword({
        email: payload.email,
        password: payload.password
      });

      if (result.error || !result.data.session) {
        return json({ error: result.error?.message ?? "Invalid credentials" }, { status: 401 });
      }

      const headers = new Headers({
        "set-cookie": `sb-access-token=${encodeURIComponent(result.data.session.access_token)}; HttpOnly; Path=/; SameSite=Lax`,
        "content-type": "application/json; charset=utf-8"
      });

      return new Response(
        JSON.stringify({ data: { accessToken: result.data.session.access_token } }),
        {
          status: 200,
          headers
        }
      );
    },

    logout: async (_request: Request): Promise<Response> => {
      await deps.authClient.auth.signOut();

      const headers = new Headers({
        "set-cookie": "sb-access-token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax"
      });

      headers.set("hx-redirect", "/login");

      return new Response(null, { status: 204, headers });
    },

    resetPassword: async (request: Request): Promise<Response> => {
      const payload = await readJson<ResetPasswordPayload>(request);

      if (payload?.email) {
        await deps.authClient.auth.resetPasswordForEmail(payload.email);
      }

      // Always 200 to avoid account enumeration.
      return json({ data: { ok: true } }, { status: 200 });
    }
  };
}

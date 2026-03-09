import { createAuthHandlers } from "../../src/endpoints/public/auth";

function createDeps(options?: { adminInsertErrorCode?: string; signupError?: string }) {
  const deleteUser = vi.fn(async () => ({ error: null }));
  const resetPasswordForEmail = vi.fn(async () => ({ data: {}, error: null }));

  const createUser = vi.fn(async () => {
    if (options?.signupError) {
      return { data: { user: null }, error: { message: options.signupError } };
    }

    return { data: { user: { id: "user-1" } }, error: null };
  });

  const insert = vi.fn(async () => {
    if (options?.adminInsertErrorCode) {
      return { error: { code: options.adminInsertErrorCode } };
    }

    return { error: null };
  });

  const deps = {
    db: {
      auth: {
        admin: {
          createUser,
          deleteUser
        }
      },
      from: vi.fn(() => ({
        insert
      }))
    },
    authClient: {
      auth: {
        signInWithPassword: vi.fn(async () => ({
          data: { session: { access_token: "token-123" } },
          error: null
        })),
        signOut: vi.fn(async () => ({ error: null })),
        resetPasswordForEmail
      }
    }
  };

  return { deps, spies: { createUser, deleteUser, insert, resetPasswordForEmail } };
}

describe("auth handlers", () => {
  it("signup creates first admin", async () => {
    const { deps, spies } = createDeps();
    const handlers = createAuthHandlers(deps as never);

    const request = new Request("http://localhost/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "admin@example.com", password: "secret123" })
    });

    const response = await handlers.signup(request);
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload.data.userId).toBe("user-1");
    expect(spies.createUser).toHaveBeenCalledTimes(1);
    expect(spies.insert).toHaveBeenCalledTimes(1);
    expect(spies.deleteUser).not.toHaveBeenCalled();
  });

  it("blocks second signup when admin already exists", async () => {
    const { deps, spies } = createDeps({ adminInsertErrorCode: "23505" });
    const handlers = createAuthHandlers(deps as never);

    const request = new Request("http://localhost/api/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "admin2@example.com", password: "secret123" })
    });

    const response = await handlers.signup(request);
    const payload = await response.json();

    expect(response.status).toBe(409);
    expect(payload.error).toContain("Admin already exists");
    expect(spies.deleteUser).toHaveBeenCalledTimes(1);
  });

  it("reset-password always returns 200", async () => {
    const { deps, spies } = createDeps();
    const handlers = createAuthHandlers(deps as never);

    const withEmail = await handlers.resetPassword(
      new Request("http://localhost/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "user@example.com" })
      })
    );

    const withoutEmail = await handlers.resetPassword(
      new Request("http://localhost/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({})
      })
    );

    expect(withEmail.status).toBe(200);
    expect(withoutEmail.status).toBe(200);
    expect(spies.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });
});

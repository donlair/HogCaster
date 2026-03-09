import { F, T } from "../../lib/db-schema";
import { createSupabaseVaultProvider } from "./vault-provider";

function mockDb(config: {
  appSecretsSelect?: { data: unknown; error: unknown };
  appSecretsUpsert?: { data: unknown; error: unknown };
  vaultCreate?: { data: unknown; error: unknown };
  vaultUpdate?: { data: unknown; error: unknown };
  vaultRead?: { data: unknown; error: unknown };
} = {}) {
  const db = {
    from: (table: string) => {
      if (table === T.APP_SECRETS) {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve(config.appSecretsSelect ?? { data: null, error: null }),
              single: () =>
                Promise.resolve(config.appSecretsSelect ?? { data: null, error: null })
            })
          }),
          upsert: () => ({
            select: () => ({
              single: () =>
                Promise.resolve(config.appSecretsUpsert ?? { data: { id: "app-secret-1" }, error: null })
            })
          })
        };
      }
      return {};
    },
    rpc: (fn: string) => {
      if (fn === F.VAULT_CREATE_SECRET) {
        return Promise.resolve(config.vaultCreate ?? { data: "vault-uuid-1", error: null });
      }
      if (fn === F.VAULT_UPDATE_SECRET) {
        return Promise.resolve(config.vaultUpdate ?? { data: null, error: null });
      }
      if (fn === F.VAULT_READ_SECRET) {
        return Promise.resolve(config.vaultRead ?? { data: [{ decrypted_secret: "my-secret" }], error: null });
      }
      return Promise.resolve({ data: null, error: { message: "unknown rpc" } });
    }
  };
  return db as never;
}

describe("SupabaseVaultProvider", () => {
  describe("upsertSecret", () => {
    it("creates a new vault secret when none exists", async () => {
      const db = mockDb({
        appSecretsSelect: { data: null, error: null },
        vaultCreate: { data: "vault-uuid-1", error: null },
        appSecretsUpsert: { data: { id: "app-secret-1" }, error: null }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test_123" });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.id).toBe("app-secret-1");
        expect(result.value.provider).toBe("supabase_vault");
        expect(result.value.name).toBe("api-key");
      }
    });

    it("updates an existing vault secret", async () => {
      const db = mockDb({
        appSecretsSelect: { data: { id: "app-secret-1", vault_secret_id: "vault-uuid-1" }, error: null }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test_updated" });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.id).toBe("app-secret-1");
      }
    });

    it("returns error when vault create fails", async () => {
      const db = mockDb({
        appSecretsSelect: { data: null, error: null },
        vaultCreate: { data: null, error: { message: "vault error" } }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SECRET_WRITE_FAILED");
      }
    });

    it("returns error when vault update fails", async () => {
      const db = mockDb({
        appSecretsSelect: { data: { id: "app-secret-1", vault_secret_id: "vault-uuid-1" }, error: null },
        vaultUpdate: { data: null, error: { message: "update failed" } }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.upsertSecret({ name: "api-key", value: "updated" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SECRET_WRITE_FAILED");
      }
    });

    it("returns error when app_secrets query fails", async () => {
      const db = mockDb({
        appSecretsSelect: { data: null, error: { message: "db error" } }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("DATABASE_ERROR");
      }
    });
  });

  describe("readSecret", () => {
    it("reads a vault secret", async () => {
      const db = mockDb({
        appSecretsSelect: { data: { id: "app-secret-1", vault_secret_id: "vault-uuid-1" }, error: null },
        vaultRead: { data: [{ decrypted_secret: "my-secret-value" }], error: null }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.readSecret("app-secret-1");

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBe("my-secret-value");
      }
    });

    it("returns error when secret record not found", async () => {
      const db = mockDb({
        appSecretsSelect: { data: null, error: { message: "not found" } }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.readSecret("missing-id");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("NOT_FOUND");
      }
    });

    it("returns error when vault_secret_id is null", async () => {
      const db = mockDb({
        appSecretsSelect: { data: { id: "app-secret-1", vault_secret_id: null }, error: null }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.readSecret("app-secret-1");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("NOT_FOUND");
      }
    });

    it("returns error when vault read fails", async () => {
      const db = mockDb({
        appSecretsSelect: { data: { id: "app-secret-1", vault_secret_id: "vault-uuid-1" }, error: null },
        vaultRead: { data: null, error: { message: "vault read error" } }
      });

      const provider = createSupabaseVaultProvider(db);
      const result = await provider.readSecret("app-secret-1");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SECRET_READ_FAILED");
      }
    });
  });
});

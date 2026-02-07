import { createEncryptedDbProvider } from "./encrypted-db-provider";

function generateBase64Key(): string {
  const key = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(key).toString("base64");
}

function mockDb(overrides: Record<string, unknown> = {}) {
  const fromChain = {
    upsert: () => fromChain,
    select: () => fromChain,
    eq: () => fromChain,
    single: () => Promise.resolve({ data: { id: "secret-1", encrypted_ciphertext: null }, error: null }),
    ...overrides
  };
  return { from: () => fromChain } as never;
}

describe("EncryptedDbProvider", () => {
  const validKey = generateBase64Key();

  describe("upsertSecret", () => {
    it("encrypts and persists a secret", async () => {
      let capturedPayload: Record<string, unknown> = {};
      const db = mockDb({
        upsert: (data: Record<string, unknown>) => {
          capturedPayload = data;
          return {
            select: () => ({
              single: () => Promise.resolve({ data: { id: "secret-1" }, error: null })
            })
          };
        }
      });

      const provider = createEncryptedDbProvider(db, validKey);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test_123" });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.id).toBe("secret-1");
        expect(result.value.provider).toBe("encrypted_db");
        expect(result.value.name).toBe("api-key");
      }
      expect(capturedPayload).toHaveProperty("encrypted_ciphertext");
      expect(typeof capturedPayload.encrypted_ciphertext).toBe("string");
      expect(capturedPayload.encrypted_ciphertext).not.toBe("sk_test_123");
    });

    it("returns error when DB insert fails", async () => {
      const db = mockDb({
        upsert: () => ({
          select: () => ({
            single: () => Promise.resolve({ data: null, error: { message: "insert failed" } })
          })
        })
      });

      const provider = createEncryptedDbProvider(db, validKey);
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("DATABASE_ERROR");
      }
    });

    it("returns error for invalid encryption key", async () => {
      const db = mockDb();
      const provider = createEncryptedDbProvider(db, "not-valid-base64-key-wrong-length");
      const result = await provider.upsertSecret({ name: "api-key", value: "sk_test" });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SECRET_WRITE_FAILED");
      }
    });
  });

  describe("readSecret", () => {
    it("decrypts a previously encrypted secret (round-trip)", async () => {
      const plainText = "my-super-secret-api-key";
      let storedCiphertext = "";

      const upsertDb = mockDb({
        upsert: (data: { encrypted_ciphertext?: string }) => {
          storedCiphertext = data.encrypted_ciphertext ?? "";
          return {
            select: () => ({
              single: () => Promise.resolve({ data: { id: "secret-1" }, error: null })
            })
          };
        }
      });

      const provider = createEncryptedDbProvider(upsertDb, validKey);
      await provider.upsertSecret({ name: "api-key", value: plainText });

      const readDb = mockDb({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({ data: { encrypted_ciphertext: storedCiphertext }, error: null })
          })
        })
      });

      const readProvider = createEncryptedDbProvider(readDb, validKey);
      const result = await readProvider.readSecret("secret-1");

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBe(plainText);
      }
    });

    it("returns error when secret not found", async () => {
      const db = mockDb({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({ data: null, error: { message: "not found" } })
          })
        })
      });

      const provider = createEncryptedDbProvider(db, validKey);
      const result = await provider.readSecret("missing-id");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("NOT_FOUND");
      }
    });

    it("returns error when ciphertext is null", async () => {
      const db = mockDb({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({ data: { encrypted_ciphertext: null }, error: null })
          })
        })
      });

      const provider = createEncryptedDbProvider(db, validKey);
      const result = await provider.readSecret("secret-1");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("NOT_FOUND");
      }
    });

    it("returns error when decryption fails (wrong key)", async () => {
      const otherKey = generateBase64Key();
      let storedCiphertext = "";

      const upsertDb = mockDb({
        upsert: (data: { encrypted_ciphertext?: string }) => {
          storedCiphertext = data.encrypted_ciphertext ?? "";
          return {
            select: () => ({
              single: () => Promise.resolve({ data: { id: "secret-1" }, error: null })
            })
          };
        }
      });

      const provider = createEncryptedDbProvider(upsertDb, validKey);
      await provider.upsertSecret({ name: "api-key", value: "secret-value" });

      const readDb = mockDb({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({ data: { encrypted_ciphertext: storedCiphertext }, error: null })
          })
        })
      });

      const wrongKeyProvider = createEncryptedDbProvider(readDb, otherKey);
      const result = await wrongKeyProvider.readSecret("secret-1");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SECRET_READ_FAILED");
      }
    });
  });
});

import type { SupabaseClient } from "@supabase/supabase-js";
import { T } from "../../lib/db-schema";
import { err, ok, type ModuleError, type Result } from "../../lib/result";
import type { SecretDescriptor, SecretProvider } from "./types";

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

function hasId(value: unknown): value is { id: string } {
  return Boolean(value) && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";
}

function hasEncryptedCiphertext(value: unknown): value is { encrypted_ciphertext: string | null } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    Object.prototype.hasOwnProperty.call(value, "encrypted_ciphertext")
  );
}

function decodeKey(base64: string): Uint8Array {
  return Uint8Array.from(Buffer.from(base64, "base64"));
}

async function importAesKey(base64Key: string): Promise<CryptoKey> {
  const raw = decodeKey(base64Key);
  if (raw.byteLength !== 32) {
    throw new Error("SECRET_ENCRYPTION_KEY must be base64-encoded 32-byte key");
  }

  return crypto.subtle.importKey("raw", raw as unknown as ArrayBuffer, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encrypt(plainText: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plainText));
  return Buffer.concat([Buffer.from(iv), Buffer.from(cipher)]).toString("base64");
}

async function decrypt(payloadBase64: string, key: CryptoKey): Promise<string> {
  const payload = Buffer.from(payloadBase64, "base64");
  const iv = payload.subarray(0, 12);
  const ciphertext = payload.subarray(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}

export function createEncryptedDbProvider(db: SupabaseClient, encryptionKeyBase64: string): SecretProvider {
  return {
    async upsertSecret({ name, value, description }): Promise<Result<SecretDescriptor, ModuleError>> {
      try {
        const key = await importAesKey(encryptionKeyBase64);
        const encrypted = await encrypt(value, key);

        const result = await db
          .from(T.APP_SECRETS)
          .upsert(
            {
              name,
              provider: "encrypted_db",
              description: description ?? null,
              vault_secret_id: null,
              encrypted_ciphertext: encrypted
            },
            { onConflict: "name" }
          )
          .select("id")
          .single();

        if (result.error || !result.data) {
          return err(toError("DATABASE_ERROR", "Failed to persist encrypted secret", { error: result.error?.message }));
        }

        if (!hasId(result.data)) {
          return err(toError("DATABASE_ERROR", "Secret id missing in encrypted secret response"));
        }

        return ok({ id: result.data.id, provider: "encrypted_db", name });
      } catch (error) {
        return err(toError("SECRET_WRITE_FAILED", "Failed to encrypt secret", { error: String(error) }));
      }
    },

    async readSecret(secretId: string): Promise<Result<string, ModuleError>> {
      try {
        const result = await db
          .from(T.APP_SECRETS)
          .select("encrypted_ciphertext")
          .eq("id", secretId)
          .single();

        if (result.error || !result.data) {
          return err(toError("NOT_FOUND", "Secret not found", { secretId }));
        }

        if (!hasEncryptedCiphertext(result.data)) {
          return err(toError("NOT_FOUND", "Encrypted payload missing", { secretId }));
        }

        const payload = result.data.encrypted_ciphertext;
        if (!payload) {
          return err(toError("NOT_FOUND", "Encrypted payload missing", { secretId }));
        }

        const key = await importAesKey(encryptionKeyBase64);
        const value = await decrypt(payload, key);
        return ok(value);
      } catch (error) {
        return err(toError("SECRET_READ_FAILED", "Failed to decrypt secret", { error: String(error) }));
      }
    }
  };
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { F, T } from "../../lib/db-schema";
import { err, ok, type ModuleError, type Result } from "../../lib/result";
import type { SecretDescriptor, SecretProvider } from "./types";

function toError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

interface AppSecretPointerRow {
  id: string;
  vault_secret_id: string | null;
}

interface SecretIdRow {
  id: string;
}

function isAppSecretPointerRow(value: unknown): value is AppSecretPointerRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && (row.vault_secret_id === null || typeof row.vault_secret_id === "string");
}

function isSecretIdRow(value: unknown): value is SecretIdRow {
  return Boolean(value) && typeof value === "object" && typeof (value as { id?: unknown }).id === "string";
}

function hasVaultPointer(value: unknown): value is { vault_secret_id: string | null } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    ((value as { vault_secret_id?: unknown }).vault_secret_id === null ||
      typeof (value as { vault_secret_id?: unknown }).vault_secret_id === "string")
  );
}

function isVaultReadRow(value: unknown): value is { decrypted_secret?: string } {
  return Boolean(value) && typeof value === "object";
}

export function createSupabaseVaultProvider(db: SupabaseClient): SecretProvider {
  return {
    async upsertSecret({ name, value, description }): Promise<Result<SecretDescriptor, ModuleError>> {
      const existingResult = await db
        .from(T.APP_SECRETS)
        .select("id, vault_secret_id")
        .eq("name", name)
        .maybeSingle();

      if (existingResult.error) {
        return err(toError("DATABASE_ERROR", "Failed to query app_secrets", { error: existingResult.error.message }));
      }

      const existingRaw = existingResult.data;
      const existing = isAppSecretPointerRow(existingRaw) ? existingRaw : null;
      if (existing?.vault_secret_id) {
        const update = await db.rpc(F.VAULT_UPDATE_SECRET, {
          secret_id: existing.vault_secret_id,
          new_secret: value
        });

        if (update.error) {
          return err(toError("SECRET_WRITE_FAILED", "Failed to update vault secret", { error: update.error.message }));
        }

        return ok({ id: existing.id, provider: "supabase_vault", name });
      }

      const created = await db.rpc(F.VAULT_CREATE_SECRET, {
        secret: value,
        name,
        description: description ?? ""
      });

      if (created.error || !created.data) {
        return err(toError("SECRET_WRITE_FAILED", "Failed to create vault secret", { error: created.error?.message }));
      }

      const vaultSecretId = String(created.data);

      const upsert = await db.from(T.APP_SECRETS).upsert(
        {
          name,
          provider: "supabase_vault",
          description: description ?? null,
          vault_secret_id: vaultSecretId,
          encrypted_ciphertext: null
        },
        { onConflict: "name" }
      ).select("id").single();

      if (upsert.error || !upsert.data) {
        return err(toError("DATABASE_ERROR", "Failed to persist app_secrets record", { error: upsert.error?.message }));
      }

      if (!isSecretIdRow(upsert.data)) {
        return err(toError("DATABASE_ERROR", "Secret id missing in upsert response"));
      }

      return ok({ id: upsert.data.id, provider: "supabase_vault", name });
    },

    async readSecret(secretId: string): Promise<Result<string, ModuleError>> {
      const record = await db
        .from(T.APP_SECRETS)
        .select("vault_secret_id")
        .eq("id", secretId)
        .single();

      if (record.error || !record.data) {
        return err(toError("NOT_FOUND", "Secret record not found", { secretId }));
      }

      if (!hasVaultPointer(record.data)) {
        return err(toError("NOT_FOUND", "Vault secret pointer missing", { secretId }));
      }

      const vaultSecretId = record.data.vault_secret_id;
      if (!vaultSecretId) {
        return err(toError("NOT_FOUND", "Vault secret pointer missing", { secretId }));
      }

      const secret = await db.rpc(F.VAULT_READ_SECRET, { secret_id: vaultSecretId });
      if (secret.error || !secret.data) {
        return err(toError("SECRET_READ_FAILED", "Failed to read vault secret", { error: secret.error?.message }));
      }

      const row = Array.isArray(secret.data) ? secret.data[0] : secret.data;
      const value = isVaultReadRow(row) ? row.decrypted_secret : undefined;
      if (!value) {
        return err(toError("NOT_FOUND", "Decrypted secret missing", { secretId }));
      }

      return ok(value);
    }
  };
}

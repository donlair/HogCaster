import type { SupabaseClient } from "@supabase/supabase-js";
import { getEnv } from "../../lib/config";
import { createEncryptedDbProvider } from "./encrypted-db-provider";
import type { SecretProvider } from "./types";
import { createSupabaseVaultProvider } from "./vault-provider";

export type { SecretDescriptor, SecretProvider } from "./types";

export function createSecretProvider(db: SupabaseClient, options?: {
  preferred?: "supabase_vault" | "encrypted_db";
  encryptionKeyBase64?: string;
}): SecretProvider {
  const preferred = options?.preferred ?? "supabase_vault";

  if (preferred === "encrypted_db") {
    const key = options?.encryptionKeyBase64 ?? getEnv().SECRET_ENCRYPTION_KEY;
    if (!key) {
      throw new Error("SECRET_ENCRYPTION_KEY is required when using encrypted_db provider");
    }

    return createEncryptedDbProvider(db, key);
  }

  return createSupabaseVaultProvider(db);
}

import type { ModuleError, Result } from "../../lib/result";

export interface SecretDescriptor {
  id: string;
  provider: "supabase_vault" | "encrypted_db";
  name: string;
}

export interface SecretProvider {
  upsertSecret(params: {
    name: string;
    value: string;
    description?: string;
  }): Promise<Result<SecretDescriptor, ModuleError>>;
  readSecret(secretId: string): Promise<Result<string, ModuleError>>;
}

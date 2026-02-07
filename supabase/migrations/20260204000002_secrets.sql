-- Secret metadata and Vault wrapper functions

CREATE TABLE app_secrets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  vault_secret_id UUID,
  encrypted_ciphertext TEXT,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_secrets_provider CHECK (provider IN ('supabase_vault', 'encrypted_db')),
  CONSTRAINT chk_app_secrets_payload CHECK (
    (provider = 'supabase_vault' AND vault_secret_id IS NOT NULL AND encrypted_ciphertext IS NULL) OR
    (provider = 'encrypted_db' AND encrypted_ciphertext IS NOT NULL AND vault_secret_id IS NULL)
  )
);

CREATE OR REPLACE FUNCTION vault_create_secret(
  secret TEXT,
  name TEXT,
  description TEXT DEFAULT ''
) RETURNS UUID AS $$
  SELECT vault.create_secret(secret, name, description);
$$ LANGUAGE sql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION vault_read_secret(secret_id UUID)
RETURNS TABLE(decrypted_secret TEXT) AS $$
BEGIN
  IF COALESCE((current_setting('request.jwt.claims', true)::jsonb ->> 'role'), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Access denied: vault operations require service role';
  END IF;

  RETURN QUERY
  SELECT ds.decrypted_secret
  FROM vault.decrypted_secrets ds
  WHERE ds.id = secret_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION vault_update_secret(
  secret_id UUID,
  new_secret TEXT
) RETURNS VOID AS $$
DECLARE
  existing RECORD;
BEGIN
  IF COALESCE((current_setting('request.jwt.claims', true)::jsonb ->> 'role'), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Access denied: vault operations require service role';
  END IF;

  SELECT name, description INTO existing
  FROM vault.secrets
  WHERE id = secret_id;

  PERFORM vault.update_secret(secret_id, new_secret, existing.name, existing.description);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

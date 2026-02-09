# Encryption Spec

## Overview

HogCaster stores third-party API keys (PostHog personal API keys, Resend API keys) and webhook signing secrets in the database. These secrets must be encrypted at rest to prevent exposure in case of database compromise.

## Approach: Supabase Vault

We use **Supabase Vault** (powered by `pgsodium`) for encrypting secrets at rest, as specified in the README.

### Why Supabase Vault

| Approach | Pros | Cons |
|----------|------|------|
| **Supabase Vault** (chosen) | Managed by Supabase, no app-level crypto code, transparent column encryption, key management handled by pgsodium | Supabase-specific, less portable |
| App-level AES-256-GCM | Portable, explicit control | Must manage master key, encryption/decryption in app code |
| Postgres pgcrypto | Database-level | Manual key management in SQL |

Supabase Vault is the right choice because:
1. We're already committed to Supabase as our database
2. Key management is handled automatically by pgsodium
3. No encryption/decryption code to write or maintain in the application layer
4. Secrets are encrypted at rest and only decrypted when accessed via SQL

### How pgsodium Works

pgsodium is a Postgres extension that provides libsodium-based encryption primitives directly inside the database. Key details:

- **Server-level key management** — pgsodium manages encryption keys in a keyring stored outside the database, in the Postgres server's config directory. This means the keys are never stored in database tables and survive `pg_dump`/`pg_restore` cycles.
- **Encryption functions** — Supabase Vault uses pgsodium's `crypto_aead_det_encrypt` for encryption and `crypto_aead_det_decrypt` for decryption. These are deterministic authenticated encryption functions (AEAD) from libsodium.
- **Keys never exposed to the application** — Vault abstracts all key management. The application never sees, stores, or transmits encryption keys. Vault RPCs handle all crypto operations internally.
- **Transparent to the developer** — From the application's perspective, the flow is simple: pass plaintext in, receive a UUID back (and reverse). All encryption/decryption happens inside the database via Vault RPCs.

### What Gets Encrypted

| Table | Column | Contains |
|-------|--------|----------|
| `posthog_connections` | `api_key` | PostHog personal API key |
| `resend_connections` | `api_key` | Resend API key |
| Resend webhook signing secret | N/A (env var) | **NOT encrypted via Vault** — stored as `RESEND_WEBHOOK_SECRET` environment variable |

All other data (broadcast content, emails, subscription state) is stored in plaintext — it is not secret.

### What Is NOT Encrypted

Only third-party API credentials are encrypted. User data and operational data are stored in plaintext:

| Table | What It Stores | Why Not Encrypted |
|-------|---------------|-------------------|
| `broadcasts` | All columns (subject, body, status, timestamps) | Broadcast content is not secret — it is user-authored content intended to be sent to subscribers |
| `broadcast_sends` | Email addresses and send data (status, timestamps) | Operational send tracking data, not secret credentials |
| `subscriptions` | Email and status | Operational data — subscriber email addresses and subscription state |
| `webhook_events` | Event metadata (type, payload, timestamps) | Operational data — webhook delivery records for debugging and auditing |

> **Note:** The Resend webhook signing secret is stored as an environment variable (`RESEND_WEBHOOK_SECRET`), not in Vault. Unlike API keys, it is system-level config needed synchronously on every incoming webhook for HMAC signature verification. Vault lookup would add latency on this hot path. See [Security Spec](../auth/security.md#webhook-secret-storage) for rationale.

## Vault Usage

### Storing a Secret

```sql
-- Store a secret in Supabase Vault
SELECT vault.create_secret('re_abc123_actual_api_key', 'resend_api_key', 'Resend API key for sending emails');
```

### Reading a Secret

```sql
-- Read a decrypted secret
SELECT decrypted_secret
FROM vault.decrypted_secrets
WHERE name = 'resend_api_key';
```

### Application Integration

Store the Vault secret ID in the connection table, and look up the decrypted value when needed:

```typescript
// When saving a connection
async function saveResendConnection(apiKey: string, fromEmail: string, fromName?: string) {
  // Store the API key in Vault
  const { data: secret } = await supabase.rpc('vault_create_secret', {
    secret: apiKey,
    name: `resend_api_key`,
    description: 'Resend API key',
  });

  // Store the Vault secret ID in the connection table
  await supabase.from('resend_connections').upsert({
    api_key: secret.id, // Vault secret ID, not the raw key
    from_email: fromEmail,
    from_name: fromName,
  });
}

// When reading a connection
async function getResendApiKey(): Promise<string> {
  const { data: connection } = await supabase
    .from('resend_connections')
    .select('api_key')
    .single();

  const { data: secret } = await supabase.rpc('vault_read_secret', {
    secret_id: connection.api_key,
  });

  return secret.decrypted_secret;
}
```

### Why Vault UUID for v1.0

The Vault UUID approach (storing the secret's UUID in the connection table and decrypting via `vault_read_secret` RPC) was chosen for v1.0 because:

1. **Predictable behavior** — The application explicitly controls when decryption happens, making the data flow easy to reason about and debug
2. **No pgsodium configuration dependency** — TCE requires specific pgsodium setup that varies by Supabase project and plan tier; Vault UUID works on all Supabase projects with Vault enabled
3. **Clear separation of concerns** — The connection table stores a reference (UUID), not ciphertext, making it obvious that the column is a Vault pointer rather than encrypted data
4. **Simpler testing** — Unit tests can mock the `vault_read_secret` RPC without needing a pgsodium-enabled test database

## Vault Setup (Step-by-Step)

### Prerequisites

Supabase Vault is powered by the `pgsodium` extension, which is enabled by default on Supabase projects.

### 1. Verify Vault is Available

```sql
-- Check that pgsodium extension is enabled
SELECT * FROM pg_extension WHERE extname = 'pgsodium';

-- Verify Vault schema exists
SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'vault';
```

### 2. Store a Secret

The `vault.create_secret` function takes three parameters:

```sql
-- Function signature
vault.create_secret(
  new_secret TEXT,       -- The plaintext secret value
  new_name TEXT,         -- A unique name for the secret
  new_description TEXT   -- Optional description
) RETURNS UUID           -- Returns the secret's UUID
```

Example:

```sql
SELECT vault.create_secret(
  'phx_actual_posthog_api_key_here',
  'posthog_api_key',
  'PostHog Personal API Key for HogCaster'
);
-- Returns: '550e8400-e29b-41d4-a716-446655440000'
```

### 3. Read a Decrypted Secret

```sql
-- By name
SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'posthog_api_key';

-- By ID
SELECT decrypted_secret FROM vault.decrypted_secrets WHERE id = '550e8400-...';
```

### 4. Update a Secret

```sql
SELECT vault.update_secret(
  '550e8400-e29b-41d4-a716-446655440000',  -- secret UUID
  'new_secret_value',                        -- new plaintext value
  'posthog_api_key',                         -- name (unchanged)
  'Updated PostHog API Key'                  -- description
);
```

### 5. Delete a Secret

```sql
SELECT vault.delete_secret('550e8400-e29b-41d4-a716-446655440000');
```

### RPC Functions for Application Access

The application accesses Vault via Supabase RPC calls. These functions must be created in the database:

```sql
-- Create RPC to store a secret
CREATE OR REPLACE FUNCTION vault_create_secret(
  secret TEXT,
  name TEXT,
  description TEXT DEFAULT ''
) RETURNS UUID AS $$
  SELECT vault.create_secret(secret, name, description);
$$ LANGUAGE sql SECURITY DEFINER;

-- Create RPC to read a decrypted secret
CREATE OR REPLACE FUNCTION vault_read_secret(
  secret_id UUID
) RETURNS TABLE(decrypted_secret TEXT) AS $$
  SELECT decrypted_secret FROM vault.decrypted_secrets WHERE id = secret_id;
$$ LANGUAGE sql SECURITY DEFINER;

-- Create RPC to update a secret (preserves existing name/description)
CREATE OR REPLACE FUNCTION vault_update_secret(
  secret_id UUID,
  new_secret TEXT
) RETURNS VOID AS $$
DECLARE
  existing RECORD;
BEGIN
  SELECT name, description INTO existing FROM vault.secrets WHERE id = secret_id;
  PERFORM vault.update_secret(secret_id, new_secret, existing.name, existing.description);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
```

**Migration:** These functions are created in the consolidated migration `20260210000001_initial_schema.sql`.

**Note:** These functions use `SECURITY DEFINER` to allow the application (via service role) to access Vault without granting direct access to the vault schema.

### Access Control and Security

#### `SECURITY DEFINER` Scope

The Vault RPC functions (`vault_create_secret`, `vault_read_secret`, `vault_update_secret`) use `SECURITY DEFINER`, meaning they execute with the privileges of the function owner (typically the `postgres` role), not the calling user. This is necessary because:

- The `vault` schema is not accessible to regular roles
- Only `SECURITY DEFINER` functions can bridge the permission gap

#### Access Pattern

| Caller | Can Call Vault RPCs? | Notes |
|--------|---------------------|-------|
| Service role (`SUPABASE_SERVICE_ROLE_KEY`) | Yes | Bypasses RLS; used by the Bun server for all Vault operations |
| Anon key (`SUPABASE_ANON_KEY`) | No | RPC functions should have explicit role checks; anon should never access secrets |
| Authenticated user (JWT) | No | Not needed — admin accesses secrets indirectly via the API layer |

To enforce this, add a role check inside each RPC function:

```sql
-- Example: restrict vault_read_secret to service role only
CREATE OR REPLACE FUNCTION vault_read_secret(
  secret_id UUID
) RETURNS TABLE(decrypted_secret TEXT) AS $$
BEGIN
  -- Verify caller is using the service role
  IF current_setting('request.jwt.claims', true)::json->>'role' != 'service_role' THEN
    RAISE EXCEPTION 'Access denied: vault operations require service role';
  END IF;

  RETURN QUERY SELECT ds.decrypted_secret FROM vault.decrypted_secrets ds WHERE ds.id = secret_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
```

#### Audit Logging

All Vault operations should be logged for security auditing. Log the operation type and secret identifier, but **never** the decrypted value:

```typescript
// In the application layer
async function getDecryptedSecret(secretId: string): Promise<string> {
  logger.info('vault.read', { secretId, operation: 'read' });

  const { data, error } = await supabase.rpc('vault_read_secret', {
    secret_id: secretId,
  });

  if (error) {
    logger.error('vault.read_failed', { secretId, error: error.message });
    throw new Error(`Failed to read secret from Vault: ${error.message}`);
  }

  // Never log: data[0].decrypted_secret
  return data[0].decrypted_secret;
}
```

#### Orphaned Secret Cleanup

When a connection is updated with a new API key, the old Vault secret becomes orphaned (no longer referenced by any connection table). Periodic cleanup prevents secret accumulation:

```sql
-- Find and delete orphaned secrets
DELETE FROM vault.secrets
WHERE name IN ('posthog_api_key', 'resend_api_key')
AND id NOT IN (
  SELECT api_key::uuid FROM posthog_connections
  UNION
  SELECT api_key::uuid FROM resend_connections
);
```

This can be run manually or as a scheduled Inngest job (monthly frequency is sufficient).

> **Deployment:** For production deployment, see [Deployment Spec](../ops/deployment.md#supabase-vault-setup) for the Supabase project creation steps and Vault verification commands.

## Error Handling

### Vault Lookup Failures

```typescript
async function getDecryptedSecret(secretId: string): Promise<string> {
  const { data, error } = await supabase.rpc('vault_read_secret', {
    secret_id: secretId,
  });

  if (error) {
    logger.error('Vault lookup failed', { secretId, error: error.message });
    throw new Error(`Failed to read secret from Vault: ${error.message}`);
  }

  if (!data || data.length === 0) {
    logger.error('Secret not found in Vault', { secretId });
    throw new Error('Secret not found in Vault. The connection may need to be reconfigured.');
  }

  return data[0].decrypted_secret;
}
```

### Common Failure Scenarios

| Scenario | Error | Resolution |
|----------|-------|------------|
| Vault extension not enabled | `pgsodium extension not found` | Enable pgsodium in Supabase dashboard |
| Secret not found | Empty result from `vault_read_secret` | Re-save the connection (which creates a new Vault secret) |
| Permission denied | `permission denied for schema vault` | Check that the RPC functions use `SECURITY DEFINER` |
| Secret ID is stale | Secret UUID in connection table doesn't match Vault | Re-save the connection |
| Vault secret UUID is null | Connection table has NULL `api_key` | Connection was never fully saved; re-run /setup |
| RPC function does not exist | `vault_create_secret` not found | Migrations not applied; run `supabase db push` |
| SECURITY DEFINER privilege error | Function owner lacks vault access | Re-create functions as `postgres` role |

## Key Rotation

### Step-by-Step Rotation Procedure

1. **Generate new API key** in the external service (PostHog or Resend dashboard)
2. **Update connection in HogCaster** via the /settings page — this:
   a. Creates a new Vault secret with the new key
   b. Updates the connection table with the new Vault secret ID
   c. The old Vault secret remains (orphaned) until cleaned up
3. **Revoke the old API key** in the external service dashboard
4. **Optional cleanup**: Delete orphaned Vault secrets:
   ```sql
   -- Find orphaned secrets (not referenced by any connection table)
   SELECT s.id, s.name FROM vault.secrets s
   WHERE s.name IN ('posthog_api_key', 'resend_api_key')
   AND s.id NOT IN (
     SELECT api_key::uuid FROM posthog_connections
     UNION
     SELECT api_key::uuid FROM resend_connections
   );
   ```

### pgsodium Key Rotation

pgsodium's internal encryption keys can be rotated via the Supabase dashboard:

1. Navigate to **Database → Extensions → pgsodium**
2. Key rotation is handled automatically when Supabase rotates project encryption keys
3. No application code changes needed — Vault re-encrypts transparently

## Testing

- Verify secrets are stored encrypted (raw database inspection shows ciphertext)
- Verify decrypted values match original plaintext
- Verify connection flows work end-to-end (store → retrieve → use)
- Verify that direct table access without Vault returns encrypted data

## Future Optimization: Transparent Column Encryption

Supabase Vault also supports transparent column encryption (TCE) where columns are automatically encrypted/decrypted:

```sql
-- Enable TCE on a column
SECURITY LABEL FOR pgsodium ON COLUMN posthog_connections.api_key
  IS 'ENCRYPT WITH KEY ID <key_id> SECURITY INVOKER';
```

With TCE, the application reads/writes plaintext values and encryption is handled transparently by the database. This eliminates the need for explicit `vault_read_secret` calls and simplifies the application code.

**Not used in v1.0** because TCE requires validating pgsodium configuration on the target Supabase project, which varies by plan tier and region. If TCE is confirmed to work reliably on the deployment target, migrating from Vault UUID to TCE is a straightforward change:

1. Enable TCE on the `api_key` columns
2. Migrate existing Vault UUIDs to plaintext values (which TCE encrypts transparently)
3. Remove the `vault_read_secret` RPC calls from the application layer

## See Also

- [Authentication Spec](../auth/authentication.md) — overall auth model
- [Security Spec](../auth/security.md) — threat model, OWASP
- [Data Schema Spec](./schema.md) — which columns are encrypted
- [Deployment Spec](../ops/deployment.md) — Supabase Vault setup

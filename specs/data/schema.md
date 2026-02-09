# Data Schema Spec

## Overview

Complete database schema for HogCaster. All tables live in the `public` schema in Supabase (Postgres).

**Single-tenant:** One instance per deployment. No organizations table, no `org_id` columns. See [ADR-002](../adr/002-multi-tenancy.md).

## Tables

### hogcaster_posthog_connections

Single-row table. Only one PostHog connection per instance. API key stored via Supabase Vault.

```sql
CREATE TABLE hogcaster_posthog_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_url TEXT NOT NULL,        -- https://us.posthog.com or self-hosted
  api_key TEXT NOT NULL,             -- Personal API Key (read-only), encrypted via Supabase Vault
  project_api_key TEXT NOT NULL,     -- Project API Key (write-only), encrypted via Supabase Vault
  project_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### hogcaster_resend_connections

Single-row table. Only one Resend connection per instance. API key stored via Supabase Vault. Webhook signing secret stored as environment variable (`RESEND_WEBHOOK_SECRET`).

```sql
CREATE TABLE hogcaster_resend_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key TEXT NOT NULL,             -- encrypted via Supabase Vault
  from_email TEXT NOT NULL,
  from_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

### hogcaster_subscriptions

Source of truth for email subscription state. See [Subscription Manager — Soft Bounce Threshold](../modules/subscription-manager.md#soft-bounce-threshold) for how `soft_bounced_at` and `status = 'soft_bounced'` are managed.

```sql
CREATE TABLE hogcaster_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL, -- links to PostHog person
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'subscribed', -- subscribed, unsubscribed, bounced, soft_bounced, complained
  unsubscribed_at TIMESTAMPTZ,
  bounced_at TIMESTAMPTZ,                   -- set when status transitions to 'bounced'
  soft_bounced_at TIMESTAMPTZ,              -- set when soft bounce threshold reached
  complained_at TIMESTAMPTZ,                -- set when complaint received
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(email)
);

CREATE INDEX idx_subscriptions_email ON hogcaster_subscriptions(email);
CREATE INDEX idx_subscriptions_status ON hogcaster_subscriptions(status);
CREATE INDEX idx_subscriptions_posthog_distinct_id ON hogcaster_subscriptions(posthog_distinct_id);
```

### Email Normalization

All email addresses are converted to lowercase and trimmed before storage: `email.toLowerCase().trim()`. This ensures consistent lookups and prevents duplicate subscriptions due to casing differences (e.g., `User@Example.com` and `user@example.com`).

**Enforcement:** Application-level normalization in v1. The repository layer applies `toLowerCase().trim()` on all email values before any INSERT, UPDATE, or SELECT query. An optional database trigger can be added later for defense-in-depth:

```sql
-- Optional: DB-level normalization trigger (deferred to post-v1)
CREATE OR REPLACE FUNCTION normalize_email()
RETURNS trigger AS $$
BEGIN
  NEW.email = lower(trim(NEW.email));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_normalize_email_subscriptions
  BEFORE INSERT OR UPDATE OF email ON hogcaster_subscriptions
  FOR EACH ROW EXECUTE FUNCTION normalize_email();
```

### hogcaster_broadcasts

```sql
CREATE TABLE hogcaster_broadcasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_markdown TEXT,                -- source markdown, converted to body_html at send time
  body_html TEXT,
  body_text TEXT,
  cohort_id TEXT NOT NULL,           -- PostHog cohort ID
  cohort_name TEXT,                  -- cached cohort name from PostHog
  from_email VARCHAR(255) NOT NULL,  -- sender email (defaults from resend_connections)
  from_name VARCHAR(255),            -- sender name (defaults from resend_connections)
  reply_to VARCHAR(255),             -- reply-to address
  status TEXT DEFAULT 'draft',       -- draft, sending, sent, failed (scheduled deferred to v1.1)
  scheduled_for TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  total_recipients INTEGER,
  batches_completed INTEGER DEFAULT 0, -- tracks Inngest batch progress
  total_batches INTEGER DEFAULT 0,     -- total batches for current send
  error TEXT,                        -- error message if send failed
  stats_sent INTEGER DEFAULT 0,
  stats_delivered INTEGER DEFAULT 0,
  stats_opened INTEGER DEFAULT 0,
  stats_clicked INTEGER DEFAULT 0,
  stats_bounced INTEGER DEFAULT 0,
  stats_complained INTEGER DEFAULT 0,
  stats_failed INTEGER DEFAULT 0,
  stats_skipped INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_broadcasts_status ON hogcaster_broadcasts(status);
```

### hogcaster_broadcast_sends

Audit log of individual sends, updated by Resend webhooks.

```sql
CREATE TABLE hogcaster_broadcast_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES hogcaster_broadcasts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  posthog_distinct_id TEXT,
  status TEXT DEFAULT 'pending',     -- pending, sent, delivered, bounced, complained
  resend_email_id TEXT,              -- Resend's email ID for correlation
  idempotency_key TEXT UNIQUE,       -- ${broadcast_id}-${email}; defense-in-depth alongside Inngest step memoization and event-level id dedup. Distinct from Resend Idempotency-Key header (per-batch) and X-Entity-Ref-ID (Gmail threading)
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  bounced_at TIMESTAMPTZ,
  complained_at TIMESTAMPTZ,
  delayed_at TIMESTAMPTZ,            -- set by email.delivery_delayed webhook
  failed_at TIMESTAMPTZ,             -- set by email.failed webhook
  error TEXT,
  skipped_reason TEXT,               -- unsubscribed, no_email, invalid_email
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_broadcast_sends_resend_email_id ON hogcaster_broadcast_sends(resend_email_id);
CREATE INDEX idx_broadcast_sends_broadcast_id ON hogcaster_broadcast_sends(broadcast_id);
CREATE INDEX idx_broadcast_sends_email ON hogcaster_broadcast_sends(email);
```

### hogcaster_webhook_events

Stores processed webhook event IDs for idempotent deduplication.

```sql
CREATE TABLE hogcaster_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL UNIQUE,      -- svix-id from Resend webhook header
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_webhook_events_event_id ON hogcaster_webhook_events(event_id);
CREATE INDEX idx_webhook_events_processed_at ON hogcaster_webhook_events(processed_at);
```

**Retention:** 30 days. Older records can be purged by a scheduled job.

### hogcaster_soft_bounces

Tracks soft bounce events for threshold-based unsubscription. See [Subscription Manager — Soft Bounce Threshold](../modules/subscription-manager.md#soft-bounce-threshold) for the threshold logic (`SOFT_BOUNCE_THRESHOLD = 3`, `SOFT_BOUNCE_WINDOW_DAYS = 7`).

```sql
CREATE TABLE hogcaster_soft_bounces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL,
  bounced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_soft_bounces_posthog_distinct_id ON hogcaster_soft_bounces(posthog_distinct_id);
```

### hogcaster_admin_config

Single-row table enforcing single-admin constraint. See [Authentication Spec](../auth/authentication.md) for signup flow.

```sql
CREATE TABLE hogcaster_admin_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),  -- single-row constraint
  admin_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
```

### hogcaster_email_templates (v1.1)

<!-- NOT YET DEPLOYED — this table is not in the initial migration. Reserved for v1.1. -->

Prepared for v1.1 — not used in MVP but schema is defined for forward compatibility.

```sql
CREATE TABLE hogcaster_email_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL UNIQUE,
  subject VARCHAR(255) NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## Row Level Security (RLS)

All tables have RLS enabled. Since HogCaster is single-tenant with a single admin user, RLS policies are primarily a defense-in-depth measure.

```sql
-- Enable RLS on all tables
ALTER TABLE hogcaster_posthog_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_resend_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_broadcast_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_soft_bounces ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_admin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_email_templates ENABLE ROW LEVEL SECURITY;  -- NOT YET DEPLOYED
```

### RLS Policies

```sql
-- admin_config: Only the admin can read; insert handled by signup flow with service role
CREATE POLICY "admin_config_select" ON hogcaster_admin_config FOR SELECT
  USING (auth.uid() = admin_user_id);

-- posthog_connections: Admin-only (service role for writes during setup)
CREATE POLICY "posthog_connections_admin" ON hogcaster_posthog_connections FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

-- resend_connections: Admin-only
CREATE POLICY "resend_connections_admin" ON hogcaster_resend_connections FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

-- broadcasts: Admin-only
CREATE POLICY "broadcasts_admin" ON hogcaster_broadcasts FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

-- broadcast_sends: Admin-only for reads; system writes via service role
CREATE POLICY "broadcast_sends_admin" ON hogcaster_broadcast_sends FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

-- subscriptions: Admin-only for reads; system writes via service role
CREATE POLICY "subscriptions_admin" ON hogcaster_subscriptions FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

-- webhook_events: System-only (service role or webhook role); no direct user access needed
CREATE POLICY "webhook_events_service" ON hogcaster_webhook_events FOR ALL
  USING (false);  -- Only accessible via service role key or hogcaster_webhook role (both bypass RLS)

-- soft_bounces: System-only
CREATE POLICY "soft_bounces_service" ON hogcaster_soft_bounces FOR ALL
  USING (false);  -- Only accessible via service role key or hogcaster_webhook role

-- email_templates: Admin-only (v1.1) — NOT YET DEPLOYED
CREATE POLICY "email_templates_admin" ON hogcaster_email_templates FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));
```

**Note:** The Bun server uses the `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_WEBHOOK_KEY` for webhook/unsubscribe endpoints) for database operations, which bypasses RLS. The `hogcaster_webhook` role has least-privilege grants limited to the tables needed for webhook processing. RLS policies protect against direct Supabase client access (e.g., if the anon key were exposed).

## CHECK Constraints

Status columns use CHECK constraints to enforce valid enum values:

```sql
-- subscriptions.status
ALTER TABLE hogcaster_subscriptions
  ADD CONSTRAINT chk_subscriptions_status
  CHECK (status IN ('subscribed', 'unsubscribed', 'bounced', 'soft_bounced', 'complained'));

-- broadcasts.status
ALTER TABLE hogcaster_broadcasts
  ADD CONSTRAINT chk_broadcasts_status
  CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'scheduled', 'paused'));

-- broadcast_sends.status
ALTER TABLE hogcaster_broadcast_sends
  ADD CONSTRAINT chk_broadcast_sends_status
  CHECK (status IN ('pending', 'processing', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped'));
```

## Additional Indexes

```sql
-- broadcasts: sort by creation date (list page default sort)
CREATE INDEX idx_broadcasts_created_at ON hogcaster_broadcasts(created_at DESC);

-- broadcast_sends: sort by creation date (audit log queries)
CREATE INDEX idx_broadcast_sends_created_at ON hogcaster_broadcast_sends(created_at DESC);
```

## Database Trigger: Auto-Update Stats

The `hogcaster_increment_broadcast_stats()` function (defined below in Atomic Stats Update) can be called manually. For automated stats updates when `hogcaster_broadcast_sends` status changes, use a trigger:

```sql
CREATE OR REPLACE FUNCTION hogcaster_trigger_update_broadcast_stats()
RETURNS trigger AS $$
DECLARE
  col_name TEXT;
BEGIN
  -- Only fire on status changes
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  -- Increment the appropriate stat based on new status
  CASE NEW.status
    WHEN 'sent' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_sent := 1);
    WHEN 'delivered' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_delivered := 1);
    WHEN 'bounced' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_bounced := 1);
    WHEN 'complained' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_complained := 1);
    WHEN 'failed' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_failed := 1);
    ELSE
      NULL; -- No stat update for other statuses
  END CASE;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_broadcast_sends_stats
  AFTER UPDATE OF status ON hogcaster_broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_trigger_update_broadcast_stats();
```

**Note:** The `stats_opened`, `stats_clicked`, and `stats_failed` fields are updated by the application layer (not by this trigger) because opens/clicks don't change `hogcaster_broadcast_sends.status` — they only update timestamp fields.

## Database Trigger: Auto-Update `updated_at`

Automatically update the `updated_at` column on row modifications for tables that have this column:

```sql
CREATE OR REPLACE FUNCTION hogcaster_update_updated_at_column()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply to subscriptions
CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON hogcaster_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

-- Apply to broadcasts
CREATE TRIGGER trg_broadcasts_updated_at
  BEFORE UPDATE ON hogcaster_broadcasts
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

-- Apply to email_templates (v1.1) — NOT YET DEPLOYED
CREATE TRIGGER trg_email_templates_updated_at
  BEFORE UPDATE ON hogcaster_email_templates
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();
```

**Note:** The `hogcaster_increment_broadcast_stats()` function already sets `updated_at = now()` explicitly, so the trigger on `hogcaster_broadcasts` is redundant for stats updates but ensures consistency for all other update paths.

## Migration Strategy

### Versioning Scheme

Migrations use Supabase CLI and are stored in `supabase/migrations/`. Each migration file follows the naming convention:

```
supabase/migrations/
  YYYYMMDDHHMMSS_description.sql
```

### Migration Files

A single consolidated migration contains all tables, constraints, indexes, functions, triggers, RLS policies, and the webhook role:

```
20260210000001_initial_schema.sql
```

All tables and functions use the `hogcaster_` prefix from creation to avoid collisions in shared Supabase instances. Includes Vault RPCs (`hogcaster_vault_create_secret`, `hogcaster_vault_read_secret`, `hogcaster_vault_update_secret`).

### Commands

```bash
# Create a new migration
supabase migration new <description>

# Apply all pending migrations locally
supabase db reset

# Push migrations to remote Supabase project
supabase db push

# Check migration status
supabase migration list
```

## Foreign Key Policies

| Parent | Child | On Delete |
|--------|-------|-----------|
| `hogcaster_broadcasts` | `hogcaster_broadcast_sends` | CASCADE — deleting a broadcast removes its send records |

## Atomic Stats Update

```sql
CREATE OR REPLACE FUNCTION hogcaster_increment_broadcast_stats(
  p_broadcast_id UUID,
  p_sent INTEGER DEFAULT 0,
  p_delivered INTEGER DEFAULT 0,
  p_opened INTEGER DEFAULT 0,
  p_clicked INTEGER DEFAULT 0,
  p_bounced INTEGER DEFAULT 0,
  p_complained INTEGER DEFAULT 0,
  p_failed INTEGER DEFAULT 0,
  p_skipped INTEGER DEFAULT 0
)
RETURNS void AS $$
BEGIN
  UPDATE hogcaster_broadcasts
  SET
    stats_sent = stats_sent + p_sent,
    stats_delivered = stats_delivered + p_delivered,
    stats_opened = stats_opened + p_opened,
    stats_clicked = stats_clicked + p_clicked,
    stats_bounced = stats_bounced + p_bounced,
    stats_complained = stats_complained + p_complained,
    stats_failed = stats_failed + p_failed,
    stats_skipped = stats_skipped + p_skipped,
    updated_at = now()
  WHERE id = p_broadcast_id;
END;
$$ LANGUAGE plpgsql;
```

## Data Retention Summary

| Table | Retention | Purge Strategy |
|-------|-----------|----------------|
| `hogcaster_broadcast_sends` | 90 days | Scheduled Inngest job |
| `hogcaster_webhook_events` | 30 days | Scheduled Inngest job |
| `hogcaster_soft_bounces` | 30 days | Scheduled Inngest job |
| All other tables | Indefinite | Manual cleanup |

## Supabase Type Generation

HogCaster uses Supabase's CLI to generate TypeScript types from the database schema, ensuring type-safe database access without hand-written type definitions for DB columns.

### Generation Command

```bash
supabase gen types typescript --local > src/lib/database.types.ts
```

The generated file is **committed to git** and regenerated after every migration.

### CI Verification

To prevent type drift (e.g., a migration is applied but types are not regenerated), CI runs:

```bash
supabase gen types typescript --local > src/lib/database.types.ts
git diff --exit-code src/lib/database.types.ts
```

If the generated output differs from the committed file, the CI step fails.

### Usage in Repositories

```typescript
import type { Database } from '@/lib/database.types';

type BroadcastRow = Database['public']['Tables']['hogcaster_broadcasts']['Row'];
type BroadcastInsert = Database['public']['Tables']['hogcaster_broadcasts']['Insert'];
type BroadcastUpdate = Database['public']['Tables']['hogcaster_broadcasts']['Update'];
```

### Convention

- **Never hand-write types that mirror DB columns.** Use `Row`, `Insert`, and `Update` helpers from `database.types.ts` in repository code.
- **Module `types.ts` defines public API types.** These are the types exposed to handlers and other modules. The repository layer maps between `database.types.ts` row types and module public types.
- This separation ensures that DB schema changes are caught by type generation, while module consumers are insulated from column-level details.

## Webhook Role

A least-privilege `hogcaster_webhook` Postgres role is created by the consolidated migration `20260210000001_initial_schema.sql` for use by webhook and unsubscribe endpoints. This role has minimal grants:

| Table | Permissions |
|-------|-------------|
| `hogcaster_webhook_events` | INSERT, SELECT |
| `hogcaster_broadcast_sends` | SELECT, UPDATE |
| `hogcaster_subscriptions` | SELECT, UPDATE |
| `hogcaster_soft_bounces` | INSERT, SELECT |
| `hogcaster_broadcasts` | SELECT |

To use this role, generate a Supabase-compatible JWT with `role: "hogcaster_webhook"` using `scripts/generate-webhook-jwt.ts` and set it as `SUPABASE_WEBHOOK_KEY`.

## See Also

- [Encryption Spec](./encryption.md) — which columns are encrypted and how
- [ADR-002: Single-Tenant](../adr/002-multi-tenancy.md) — deployment model rationale
- [API Endpoints Spec](../api/endpoints.md) — CRUD coverage per table
- [Observability Spec](../ops/observability.md) — retention policies and purge jobs

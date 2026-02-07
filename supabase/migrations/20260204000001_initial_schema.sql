-- Initial schema for HogCaster
-- Contains all tables, indexes, functions, triggers, RLS policies, and constraints.
-- Split into incremental migrations once the schema is deployed to production.

-- =============================================================================
-- Tables
-- =============================================================================

-- admin_config: Single-row table enforcing single-admin constraint
CREATE TABLE admin_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),  -- single-row constraint
  admin_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- posthog_connections: Single-row table. Only one PostHog connection per instance.
-- API key stored via Supabase Vault.
CREATE TABLE posthog_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_url TEXT NOT NULL,        -- https://us.posthog.com or self-hosted
  api_key TEXT NOT NULL,             -- Personal API Key (read-only), encrypted via Supabase Vault
  project_api_key TEXT NOT NULL,     -- Project API Key (write-only), encrypted via Supabase Vault
  project_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- resend_connections: Single-row table. Only one Resend connection per instance.
-- API key stored via Supabase Vault.
CREATE TABLE resend_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  api_key TEXT NOT NULL,             -- encrypted via Supabase Vault
  from_email TEXT NOT NULL,
  from_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- subscriptions: Source of truth for email subscription state.
CREATE TABLE subscriptions (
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

CREATE INDEX idx_subscriptions_email ON subscriptions(email);
CREATE INDEX idx_subscriptions_status ON subscriptions(status);
CREATE INDEX idx_subscriptions_posthog_distinct_id ON subscriptions(posthog_distinct_id);

-- broadcasts
CREATE TABLE broadcasts (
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

CREATE INDEX idx_broadcasts_status ON broadcasts(status);

-- broadcast_sends: Audit log of individual sends, updated by Resend webhooks.
CREATE TABLE broadcast_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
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

CREATE INDEX idx_broadcast_sends_resend_email_id ON broadcast_sends(resend_email_id);
CREATE INDEX idx_broadcast_sends_broadcast_id ON broadcast_sends(broadcast_id);
CREATE INDEX idx_broadcast_sends_email ON broadcast_sends(email);

-- webhook_events: Stores processed webhook event IDs for idempotent deduplication.
-- Retention: 30 days.
CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL UNIQUE,      -- svix-id from Resend webhook header
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_webhook_events_event_id ON webhook_events(event_id);
CREATE INDEX idx_webhook_events_processed_at ON webhook_events(processed_at);

-- soft_bounces: Tracks soft bounce events for threshold-based unsubscription.
-- Retention: 30 days.
CREATE TABLE soft_bounces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL,
  bounced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_soft_bounces_posthog_distinct_id ON soft_bounces(posthog_distinct_id);

-- email_templates (v1.1): Not used in MVP but schema is defined for forward compatibility.
CREATE TABLE email_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL UNIQUE,
  subject VARCHAR(255) NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- Functions
-- =============================================================================

-- Vault RPC Functions
-- These functions allow the application to access Supabase Vault via RPC calls.
-- See specs/data/encryption.md for details.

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

-- Atomic Stats Update Function
CREATE OR REPLACE FUNCTION increment_broadcast_stats(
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
  UPDATE broadcasts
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

-- Auto-update broadcast stats when broadcast_sends status changes
CREATE OR REPLACE FUNCTION trigger_update_broadcast_stats()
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
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_sent := 1);
    WHEN 'delivered' THEN
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_delivered := 1);
    WHEN 'bounced' THEN
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_bounced := 1);
    WHEN 'complained' THEN
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_complained := 1);
    WHEN 'failed' THEN
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_failed := 1);
    ELSE
      NULL; -- No stat update for other statuses
  END CASE;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Auto-update updated_at column
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- Triggers
-- =============================================================================

CREATE TRIGGER trg_broadcast_sends_stats
  AFTER UPDATE OF status ON broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION trigger_update_broadcast_stats();

CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_broadcasts_updated_at
  BEFORE UPDATE ON broadcasts
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_email_templates_updated_at
  BEFORE UPDATE ON email_templates
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- =============================================================================
-- Additional Indexes
-- =============================================================================

CREATE INDEX idx_broadcasts_created_at ON broadcasts(created_at DESC);
CREATE INDEX idx_broadcast_sends_created_at ON broadcast_sends(created_at DESC);

-- =============================================================================
-- Row Level Security
-- =============================================================================

-- All tables have RLS enabled. Since HogCaster is single-tenant with a single
-- admin user, RLS policies are primarily a defense-in-depth measure.

ALTER TABLE posthog_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE resend_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE soft_bounces ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_templates ENABLE ROW LEVEL SECURITY;

-- admin_config: Only the admin can read; insert handled by signup flow with service role
CREATE POLICY "admin_config_select" ON admin_config FOR SELECT
  USING (auth.uid() = admin_user_id);

-- posthog_connections: Admin-only (service role for writes during setup)
CREATE POLICY "posthog_connections_admin" ON posthog_connections FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- resend_connections: Admin-only
CREATE POLICY "resend_connections_admin" ON resend_connections FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- broadcasts: Admin-only
CREATE POLICY "broadcasts_admin" ON broadcasts FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- broadcast_sends: Admin-only for reads; system writes via service role
CREATE POLICY "broadcast_sends_admin" ON broadcast_sends FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- subscriptions: Admin-only for reads; system writes via service role
CREATE POLICY "subscriptions_admin" ON subscriptions FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- webhook_events: System-only (service role); no direct user access needed
CREATE POLICY "webhook_events_service" ON webhook_events FOR ALL
  USING (false);  -- Only accessible via service role key (bypasses RLS)

-- soft_bounces: System-only
CREATE POLICY "soft_bounces_service" ON soft_bounces FOR ALL
  USING (false);  -- Only accessible via service role key

-- email_templates: Admin-only (v1.1)
CREATE POLICY "email_templates_admin" ON email_templates FOR ALL
  USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

-- =============================================================================
-- CHECK Constraints
-- =============================================================================

-- Status columns use CHECK constraints to enforce valid enum values.

ALTER TABLE subscriptions
  ADD CONSTRAINT chk_subscriptions_status
  CHECK (status IN ('subscribed', 'unsubscribed', 'bounced', 'soft_bounced', 'complained'));

ALTER TABLE broadcasts
  ADD CONSTRAINT chk_broadcasts_status
  CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'scheduled', 'paused'));

ALTER TABLE broadcast_sends
  ADD CONSTRAINT chk_broadcast_sends_status
  CHECK (status IN ('pending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped'));

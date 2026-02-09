-- HogCaster: consolidated initial schema
-- All tables, functions, triggers, RLS, and webhook role in one migration.
-- Tables use hogcaster_ prefix to avoid collisions in shared Supabase instances.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================
-- 1. Tables
-- ============================================================

CREATE TABLE hogcaster_admin_config (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  admin_user_id UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_app_secrets (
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

CREATE TABLE hogcaster_posthog_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton BOOLEAN NOT NULL DEFAULT true CHECK (singleton = true),
  instance_url TEXT NOT NULL,
  api_key_secret_id UUID NOT NULL,
  project_api_key_secret_id UUID NOT NULL,
  project_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_resend_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton BOOLEAN NOT NULL DEFAULT true CHECK (singleton = true),
  api_key_secret_id UUID NOT NULL,
  from_email TEXT NOT NULL,
  from_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'subscribed',
  unsubscribed_at TIMESTAMPTZ,
  bounced_at TIMESTAMPTZ,
  soft_bounced_at TIMESTAMPTZ,
  complained_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_broadcasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_markdown TEXT,
  body_html TEXT,
  body_text TEXT,
  cohort_id TEXT NOT NULL,
  cohort_name TEXT,
  from_email TEXT NOT NULL,
  from_name TEXT,
  reply_to TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  scheduled_for TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  total_recipients INTEGER,
  batches_completed INTEGER NOT NULL DEFAULT 0,
  total_batches INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  stats_sent INTEGER NOT NULL DEFAULT 0,
  stats_delivered INTEGER NOT NULL DEFAULT 0,
  stats_opened INTEGER NOT NULL DEFAULT 0,
  stats_clicked INTEGER NOT NULL DEFAULT 0,
  stats_bounced INTEGER NOT NULL DEFAULT 0,
  stats_complained INTEGER NOT NULL DEFAULT 0,
  stats_failed INTEGER NOT NULL DEFAULT 0,
  stats_skipped INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_broadcast_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES hogcaster_broadcasts(id) ON DELETE CASCADE,
  run_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  cursor TEXT,
  processed_count BIGINT NOT NULL DEFAULT 0,
  enqueued_count BIGINT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_broadcast_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES hogcaster_broadcasts(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,
  posthog_distinct_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  resend_email_id TEXT,
  idempotency_key TEXT NOT NULL,
  claimed_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  bounced_at TIMESTAMPTZ,
  complained_at TIMESTAMPTZ,
  delayed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  error TEXT,
  skipped_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE hogcaster_soft_bounces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL,
  bounced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- 2. Constraints
-- ============================================================

ALTER TABLE hogcaster_posthog_connections
  ADD CONSTRAINT uq_posthog_connections_singleton UNIQUE (singleton),
  ADD CONSTRAINT fk_posthog_api_key_secret
    FOREIGN KEY (api_key_secret_id) REFERENCES hogcaster_app_secrets(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_posthog_project_api_key_secret
    FOREIGN KEY (project_api_key_secret_id) REFERENCES hogcaster_app_secrets(id) ON DELETE RESTRICT;

ALTER TABLE hogcaster_resend_connections
  ADD CONSTRAINT uq_resend_connections_singleton UNIQUE (singleton),
  ADD CONSTRAINT fk_resend_api_key_secret
    FOREIGN KEY (api_key_secret_id) REFERENCES hogcaster_app_secrets(id) ON DELETE RESTRICT;

ALTER TABLE hogcaster_subscriptions
  ADD CONSTRAINT uq_subscriptions_email UNIQUE (email),
  ADD CONSTRAINT chk_subscriptions_status
    CHECK (status IN ('subscribed', 'unsubscribed', 'bounced', 'soft_bounced', 'complained'));

ALTER TABLE hogcaster_broadcasts
  ADD CONSTRAINT chk_broadcasts_status
    CHECK (status IN ('draft', 'scheduled', 'sending', 'sent', 'failed', 'paused'));

ALTER TABLE hogcaster_broadcast_runs
  ADD CONSTRAINT uq_broadcast_runs_run_key UNIQUE (broadcast_id, run_key),
  ADD CONSTRAINT chk_broadcast_runs_status
    CHECK (status IN ('running', 'completed', 'failed'));

ALTER TABLE hogcaster_broadcast_sends
  ADD CONSTRAINT uq_broadcast_sends_idempotency_key UNIQUE (idempotency_key),
  ADD CONSTRAINT uq_broadcast_sends_recipient_per_broadcast UNIQUE (broadcast_id, recipient_email),
  ADD CONSTRAINT chk_broadcast_sends_status
    CHECK (status IN ('pending', 'processing', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped'));

ALTER TABLE hogcaster_webhook_events
  ADD CONSTRAINT uq_webhook_events_event_id UNIQUE (event_id);

-- ============================================================
-- 3. Indexes
-- ============================================================

CREATE UNIQUE INDEX uq_app_secrets_name ON hogcaster_app_secrets(name);

CREATE INDEX idx_subscriptions_email ON hogcaster_subscriptions(email);
CREATE INDEX idx_subscriptions_status ON hogcaster_subscriptions(status);
CREATE INDEX idx_subscriptions_posthog_distinct_id ON hogcaster_subscriptions(posthog_distinct_id);

CREATE INDEX idx_broadcasts_status ON hogcaster_broadcasts(status);
CREATE INDEX idx_broadcasts_created_at ON hogcaster_broadcasts(created_at DESC);

CREATE INDEX idx_broadcast_runs_broadcast_id ON hogcaster_broadcast_runs(broadcast_id);
CREATE INDEX idx_broadcast_runs_status ON hogcaster_broadcast_runs(status);

CREATE INDEX idx_broadcast_sends_resend_email_id ON hogcaster_broadcast_sends(resend_email_id);
CREATE INDEX idx_broadcast_sends_broadcast_id ON hogcaster_broadcast_sends(broadcast_id);
CREATE INDEX idx_broadcast_sends_recipient_email ON hogcaster_broadcast_sends(recipient_email);
CREATE INDEX idx_broadcast_sends_created_at ON hogcaster_broadcast_sends(created_at DESC);
CREATE INDEX idx_broadcast_sends_claim_queue ON hogcaster_broadcast_sends(broadcast_id, status, id)
  WHERE status = 'pending';

CREATE INDEX idx_webhook_events_processed_at ON hogcaster_webhook_events(processed_at);
CREATE INDEX idx_soft_bounces_posthog_distinct_id ON hogcaster_soft_bounces(posthog_distinct_id);

-- ============================================================
-- 4. Vault wrapper functions
-- ============================================================

CREATE OR REPLACE FUNCTION hogcaster_vault_create_secret(
  secret TEXT,
  name TEXT,
  description TEXT DEFAULT ''
) RETURNS UUID AS $$
  SELECT vault.create_secret(secret, name, description);
$$ LANGUAGE sql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION hogcaster_vault_read_secret(secret_id UUID)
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

CREATE OR REPLACE FUNCTION hogcaster_vault_update_secret(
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

-- ============================================================
-- 5. Application functions
-- ============================================================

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
RETURNS VOID
SECURITY DEFINER
AS $$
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

CREATE OR REPLACE FUNCTION hogcaster_trigger_update_broadcast_stats()
RETURNS TRIGGER
SECURITY DEFINER
AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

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
    WHEN 'skipped' THEN
      PERFORM hogcaster_increment_broadcast_stats(NEW.broadcast_id, p_skipped := 1);
    ELSE
      NULL;
  END CASE;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION hogcaster_update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION hogcaster_claim_pending_broadcast_sends(
  p_broadcast_id UUID,
  p_limit INTEGER
)
RETURNS SETOF hogcaster_broadcast_sends AS $$
BEGIN
  RETURN QUERY
  WITH to_claim AS (
    SELECT id
    FROM hogcaster_broadcast_sends
    WHERE broadcast_id = p_broadcast_id
      AND status = 'pending'
    ORDER BY id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  ), claimed AS (
    UPDATE hogcaster_broadcast_sends bs
    SET
      status = 'processing',
      claimed_at = now(),
      updated_at = now()
    FROM to_claim
    WHERE bs.id = to_claim.id
    RETURNING bs.*
  )
  SELECT * FROM claimed;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION hogcaster_update_sent_broadcast_sends(
  p_sends jsonb,
  p_sent_at timestamptz
)
RETURNS VOID AS $$
BEGIN
  UPDATE hogcaster_broadcast_sends bs
  SET
    status = 'sent',
    sent_at = p_sent_at,
    resend_email_id = (s.value->>'resend_email_id'),
    error = NULL,
    updated_at = now()
  FROM jsonb_array_elements(p_sends) AS s(value)
  WHERE bs.id = (s.value->>'id')::uuid;
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- 6. Triggers
-- ============================================================

CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON hogcaster_subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

CREATE TRIGGER trg_broadcasts_updated_at
  BEFORE UPDATE ON hogcaster_broadcasts
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

CREATE TRIGGER trg_broadcast_runs_updated_at
  BEFORE UPDATE ON hogcaster_broadcast_runs
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

CREATE TRIGGER trg_broadcast_sends_updated_at
  BEFORE UPDATE ON hogcaster_broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

CREATE TRIGGER trg_app_secrets_updated_at
  BEFORE UPDATE ON hogcaster_app_secrets
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_update_updated_at_column();

CREATE TRIGGER trg_broadcast_sends_stats
  AFTER UPDATE OF status ON hogcaster_broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION hogcaster_trigger_update_broadcast_stats();

-- ============================================================
-- 7. Row-level security
-- ============================================================

ALTER TABLE hogcaster_admin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_app_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_posthog_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_resend_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_broadcast_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_broadcast_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hogcaster_soft_bounces ENABLE ROW LEVEL SECURITY;

-- Admin policies
CREATE POLICY admin_config_select ON hogcaster_admin_config
  FOR SELECT USING (auth.uid() = admin_user_id);

CREATE POLICY app_secrets_admin ON hogcaster_app_secrets
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY posthog_connections_admin ON hogcaster_posthog_connections
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY resend_connections_admin ON hogcaster_resend_connections
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY subscriptions_admin ON hogcaster_subscriptions
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY broadcasts_admin ON hogcaster_broadcasts
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY broadcast_runs_admin ON hogcaster_broadcast_runs
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY broadcast_sends_admin ON hogcaster_broadcast_sends
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM hogcaster_admin_config LIMIT 1));

CREATE POLICY webhook_events_service ON hogcaster_webhook_events
  FOR ALL USING (false);

CREATE POLICY soft_bounces_service ON hogcaster_soft_bounces
  FOR ALL USING (false);

-- ============================================================
-- 8. Webhook role + grants + scoped RLS policies
-- ============================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hogcaster_webhook') THEN
    CREATE ROLE hogcaster_webhook NOLOGIN;
  END IF;
END
$$;
GRANT hogcaster_webhook TO authenticator;
GRANT USAGE ON SCHEMA public TO hogcaster_webhook;

-- Webhook event deduplication
GRANT INSERT, SELECT ON hogcaster_webhook_events TO hogcaster_webhook;

-- Broadcast send status updates
GRANT SELECT, UPDATE ON hogcaster_broadcast_sends TO hogcaster_webhook;

-- Subscription bounce/complaint handling
GRANT SELECT, UPDATE ON hogcaster_subscriptions TO hogcaster_webhook;

-- Soft bounce tracking
GRANT INSERT, SELECT ON hogcaster_soft_bounces TO hogcaster_webhook;

-- Unsubscribe: read broadcast names
GRANT SELECT ON hogcaster_broadcasts TO hogcaster_webhook;

-- Scoped RLS policies for hogcaster_webhook role

CREATE POLICY webhook_events_webhook_write
  ON hogcaster_webhook_events
  FOR INSERT TO hogcaster_webhook
  WITH CHECK (true);

CREATE POLICY webhook_events_webhook_read
  ON hogcaster_webhook_events
  FOR SELECT TO hogcaster_webhook
  USING (true);

CREATE POLICY broadcast_sends_webhook_read
  ON hogcaster_broadcast_sends
  FOR SELECT TO hogcaster_webhook
  USING (true);

CREATE POLICY broadcast_sends_webhook_update
  ON hogcaster_broadcast_sends
  FOR UPDATE TO hogcaster_webhook
  USING (true)
  WITH CHECK (true);

CREATE POLICY subscriptions_webhook_read
  ON hogcaster_subscriptions
  FOR SELECT TO hogcaster_webhook
  USING (true);

CREATE POLICY subscriptions_webhook_update
  ON hogcaster_subscriptions
  FOR UPDATE TO hogcaster_webhook
  USING (true)
  WITH CHECK (true);

CREATE POLICY soft_bounces_webhook_write
  ON hogcaster_soft_bounces
  FOR INSERT TO hogcaster_webhook
  WITH CHECK (true);

CREATE POLICY soft_bounces_webhook_read
  ON hogcaster_soft_bounces
  FOR SELECT TO hogcaster_webhook
  USING (true);

CREATE POLICY broadcasts_webhook_read
  ON hogcaster_broadcasts
  FOR SELECT TO hogcaster_webhook
  USING (true);

-- Core tables for HogCaster

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE admin_config (
  id BOOLEAN PRIMARY KEY DEFAULT true CHECK (id = true),
  admin_user_id UUID NOT NULL REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE posthog_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton BOOLEAN NOT NULL DEFAULT true CHECK (singleton = true),
  instance_url TEXT NOT NULL,
  api_key_secret_id UUID NOT NULL,
  project_api_key_secret_id UUID NOT NULL,
  project_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE resend_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton BOOLEAN NOT NULL DEFAULT true CHECK (singleton = true),
  api_key_secret_id UUID NOT NULL,
  from_email TEXT NOT NULL,
  from_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE subscriptions (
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

CREATE TABLE broadcasts (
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

CREATE TABLE broadcast_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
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

CREATE TABLE broadcast_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  broadcast_id UUID NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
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

CREATE TABLE webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE soft_bounces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  posthog_distinct_id TEXT NOT NULL,
  bounced_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

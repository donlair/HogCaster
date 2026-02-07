-- Constraints and indexes

ALTER TABLE posthog_connections
  ADD CONSTRAINT uq_posthog_connections_singleton UNIQUE (singleton),
  ADD CONSTRAINT fk_posthog_api_key_secret
    FOREIGN KEY (api_key_secret_id) REFERENCES app_secrets(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_posthog_project_api_key_secret
    FOREIGN KEY (project_api_key_secret_id) REFERENCES app_secrets(id) ON DELETE RESTRICT;

ALTER TABLE resend_connections
  ADD CONSTRAINT uq_resend_connections_singleton UNIQUE (singleton),
  ADD CONSTRAINT fk_resend_api_key_secret
    FOREIGN KEY (api_key_secret_id) REFERENCES app_secrets(id) ON DELETE RESTRICT;

ALTER TABLE subscriptions
  ADD CONSTRAINT uq_subscriptions_email UNIQUE (email),
  ADD CONSTRAINT chk_subscriptions_status
    CHECK (status IN ('subscribed', 'unsubscribed', 'bounced', 'soft_bounced', 'complained'));

ALTER TABLE broadcasts
  ADD CONSTRAINT chk_broadcasts_status
    CHECK (status IN ('draft', 'sending', 'sent', 'failed', 'paused'));

ALTER TABLE broadcast_runs
  ADD CONSTRAINT uq_broadcast_runs_run_key UNIQUE (broadcast_id, run_key),
  ADD CONSTRAINT chk_broadcast_runs_status
    CHECK (status IN ('running', 'completed', 'failed'));

ALTER TABLE broadcast_sends
  ADD CONSTRAINT uq_broadcast_sends_idempotency_key UNIQUE (idempotency_key),
  ADD CONSTRAINT uq_broadcast_sends_recipient_per_broadcast UNIQUE (broadcast_id, recipient_email),
  ADD CONSTRAINT chk_broadcast_sends_status
    CHECK (status IN ('pending', 'processing', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped'));

ALTER TABLE webhook_events
  ADD CONSTRAINT uq_webhook_events_event_id UNIQUE (event_id);

CREATE UNIQUE INDEX uq_app_secrets_name ON app_secrets(name);

CREATE INDEX idx_subscriptions_email ON subscriptions(email);
CREATE INDEX idx_subscriptions_status ON subscriptions(status);
CREATE INDEX idx_subscriptions_posthog_distinct_id ON subscriptions(posthog_distinct_id);

CREATE INDEX idx_broadcasts_status ON broadcasts(status);
CREATE INDEX idx_broadcasts_created_at ON broadcasts(created_at DESC);

CREATE INDEX idx_broadcast_runs_broadcast_id ON broadcast_runs(broadcast_id);
CREATE INDEX idx_broadcast_runs_status ON broadcast_runs(status);

CREATE INDEX idx_broadcast_sends_resend_email_id ON broadcast_sends(resend_email_id);
CREATE INDEX idx_broadcast_sends_broadcast_id ON broadcast_sends(broadcast_id);
CREATE INDEX idx_broadcast_sends_recipient_email ON broadcast_sends(recipient_email);
CREATE INDEX idx_broadcast_sends_created_at ON broadcast_sends(created_at DESC);
CREATE INDEX idx_broadcast_sends_claim_queue ON broadcast_sends(broadcast_id, status, id)
  WHERE status = 'pending';

CREATE INDEX idx_webhook_events_processed_at ON webhook_events(processed_at);
CREATE INDEX idx_soft_bounces_posthog_distinct_id ON soft_bounces(posthog_distinct_id);

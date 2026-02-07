-- Row-level security policies

ALTER TABLE admin_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE posthog_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE resend_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcast_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE soft_bounces ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_config_select ON admin_config
  FOR SELECT USING (auth.uid() = admin_user_id);

CREATE POLICY app_secrets_admin ON app_secrets
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY posthog_connections_admin ON posthog_connections
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY resend_connections_admin ON resend_connections
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY subscriptions_admin ON subscriptions
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY broadcasts_admin ON broadcasts
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY broadcast_runs_admin ON broadcast_runs
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY broadcast_sends_admin ON broadcast_sends
  FOR ALL USING (auth.uid() = (SELECT admin_user_id FROM admin_config LIMIT 1));

CREATE POLICY webhook_events_service ON webhook_events
  FOR ALL USING (false);

CREATE POLICY soft_bounces_service ON soft_bounces
  FOR ALL USING (false);

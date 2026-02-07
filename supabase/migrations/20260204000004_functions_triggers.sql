-- Functions and triggers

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
RETURNS VOID AS $$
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

CREATE OR REPLACE FUNCTION trigger_update_broadcast_stats()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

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
    WHEN 'skipped' THEN
      PERFORM increment_broadcast_stats(NEW.broadcast_id, p_skipped := 1);
    ELSE
      NULL;
  END CASE;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION claim_pending_broadcast_sends(
  p_broadcast_id UUID,
  p_limit INTEGER
)
RETURNS SETOF broadcast_sends AS $$
BEGIN
  RETURN QUERY
  WITH to_claim AS (
    SELECT id
    FROM broadcast_sends
    WHERE broadcast_id = p_broadcast_id
      AND status = 'pending'
    ORDER BY id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  ), claimed AS (
    UPDATE broadcast_sends bs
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

CREATE TRIGGER trg_subscriptions_updated_at
  BEFORE UPDATE ON subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_broadcasts_updated_at
  BEFORE UPDATE ON broadcasts
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_broadcast_runs_updated_at
  BEFORE UPDATE ON broadcast_runs
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_broadcast_sends_updated_at
  BEFORE UPDATE ON broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_app_secrets_updated_at
  BEFORE UPDATE ON app_secrets
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER trg_broadcast_sends_stats
  AFTER UPDATE OF status ON broadcast_sends
  FOR EACH ROW
  EXECUTE FUNCTION trigger_update_broadcast_stats();

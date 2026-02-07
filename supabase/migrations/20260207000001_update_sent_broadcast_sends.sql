-- Bulk-update broadcast_sends to 'sent' status with resend email IDs
-- Replaces sequential per-row updates in send-batch worker

CREATE OR REPLACE FUNCTION update_sent_broadcast_sends(
  p_sends jsonb,
  p_sent_at timestamptz
)
RETURNS VOID AS $$
BEGIN
  UPDATE broadcast_sends bs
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

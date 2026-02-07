# Operational Runbooks

Runbooks for HogCaster production incidents. Each follows: **Symptoms → Diagnosis → Remediation → Verification**.

For general observability, logging, and alerting configuration see [specs/ops/observability.md](../specs/ops/observability.md).

---

## 1. Secret Backend Outage & Fallback Activation

### Symptoms

- Connection endpoints return 500 errors
- Logs show `vault decryption failure` or `secret provider health check failed`
- Health endpoint reports `"posthog": "degraded"` or `"resend": "degraded"`

### Diagnosis

1. Check Vault health via Supabase SQL Editor:
   ```sql
   SELECT count(*) FROM vault.secrets;
   SELECT id, name FROM vault.decrypted_secrets LIMIT 1;
   ```
2. If the `decrypted_secrets` query fails, the Vault/pgsodium extension is down.
3. Check Supabase status page for platform incidents.

### Remediation

1. Switch to encrypted DB fallback provider:
   ```sql
   UPDATE admin_config
   SET value = 'encrypted_db'
   WHERE key = 'secret_provider';
   ```
2. Re-save credentials to populate the fallback store — call the connection endpoints:
   ```sh
   # PostHog
   curl -X POST https://<app>/api/connections/posthog \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"instanceUrl":"...","apiKey":"...","projectApiKey":"...","projectId":"..."}'

   # Resend
   curl -X POST https://<app>/api/connections/resend \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"apiKey":"..."}'
   ```
   The endpoints validate credentials before storing, so a 200 confirms they work.

### Verification

1. `GET /api/health` returns `"posthog": "ok"` and `"resend": "ok"`.
2. `GET /api/connections` returns both connections with `status: "connected"`.
3. When Vault recovers, switch back:
   ```sql
   UPDATE admin_config SET value = 'vault' WHERE key = 'secret_provider';
   ```

---

## 2. Secret Rotation Procedure

### Symptoms

- Scheduled rotation window or suspected credential compromise.
- Provider dashboard shows key revoked or expiring.

### Diagnosis

1. Confirm which provider credential needs rotation (PostHog or Resend).
2. Check current connection status: `GET /api/connections`.

### Remediation

1. Obtain new credentials from the provider dashboard (PostHog or Resend).
2. POST to the relevant connection endpoint with the new credentials:
   ```sh
   # Resend rotation
   curl -X POST https://<app>/api/connections/resend \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"apiKey":"<new-api-key>"}'

   # PostHog rotation
   curl -X POST https://<app>/api/connections/posthog \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"instanceUrl":"...","apiKey":"<new-key>","projectApiKey":"<new-key>","projectId":"..."}'
   ```
   The endpoint validates the new credentials before storing. A 200 response means old credentials are replaced and the new ones are verified working.
3. Revoke the old credentials in the provider dashboard.

### Verification

1. `GET /api/connections` shows both connections as `"connected"`.
2. Trigger a test action (e.g., list cohorts for PostHog, list domains for Resend) to confirm end-to-end.
3. Monitor logs for 15 minutes for any auth errors.

---

## 3. Stuck Broadcast Recovery & Run Resume

### Symptoms

- Broadcast status is `sending` for longer than expected (>1 hour for <100k recipients).
- Inngest dashboard shows the `send-broadcast` or `send-batch` function run as failed/stalled.
- `broadcast_sends` rows stuck in `processing` status.

### Diagnosis

1. Query broadcast and run state:
   ```sql
   SELECT id, status, created_at, updated_at
   FROM broadcasts
   WHERE status = 'sending';

   SELECT id, broadcast_id, status, checkpoint_cursor, total_enqueued, created_at
   FROM broadcast_runs
   WHERE status != 'completed'
   ORDER BY created_at DESC;
   ```
2. Check for stuck `processing` rows:
   ```sql
   SELECT broadcast_id, status, count(*)
   FROM broadcast_sends
   WHERE broadcast_id = '<id>'
   GROUP BY broadcast_id, status;
   ```
3. Check Inngest dashboard for the function run — look for retry exhaustion or step failures.

### Remediation

**If `onFailure` already fired** (check Inngest dashboard for `send-batch` failure events):
- The handler should have marked stuck `processing` rows as `failed` and finalized the broadcast. Verify with the queries above.

**If `onFailure` did NOT fire** (manual cleanup needed):
1. Mark stuck `processing` sends as `failed`:
   ```sql
   UPDATE broadcast_sends
   SET status = 'failed', updated_at = now()
   WHERE broadcast_id = '<id>' AND status = 'processing';
   ```
2. Finalize the broadcast:
   ```sql
   UPDATE broadcasts
   SET status = 'failed', updated_at = now()
   WHERE id = '<id>' AND status = 'sending';

   UPDATE broadcast_runs
   SET status = 'failed', updated_at = now()
   WHERE broadcast_id = '<id>' AND status != 'completed';
   ```

**To resume a partially completed broadcast:**
- The orchestrator is checkpoint-based. Re-triggering `POST /api/broadcasts/:id/send` will resume from the last checkpoint cursor if the broadcast is reset to `draft` status first:
   ```sql
   UPDATE broadcasts SET status = 'draft' WHERE id = '<id>';
   ```
- Then trigger send again via the API. Already-sent recipients are deduplicated by the unique constraint on `(broadcast_id, recipient_email)`.

### Verification

1. No rows with `status = 'processing'`:
   ```sql
   SELECT count(*) FROM broadcast_sends
   WHERE broadcast_id = '<id>' AND status = 'processing';
   -- Should return 0
   ```
2. Broadcast status is terminal (`sent` or `failed`).
3. Inngest dashboard shows no stuck function runs.

---

## 4. Webhook Replay / Abuse Response

### Symptoms

- Spike in webhook processing volume or errors.
- Duplicate `webhook_events` rows.
- Signature verification failures in logs (`Webhook processing failed: signature_invalid`).

### Diagnosis

1. Check recent webhook volume and duplicates:
   ```sql
   SELECT date_trunc('hour', created_at) AS hour, count(*) AS total,
          count(*) - count(DISTINCT event_id) AS duplicates
   FROM webhook_events
   WHERE created_at > now() - interval '24 hours'
   GROUP BY hour
   ORDER BY hour DESC;
   ```
2. Check for signature failures in logs:
   ```sh
   vercel logs --follow | grep "signature_invalid"
   ```
   Or query the log aggregation tool for `"failureReason": "signature_invalid"`.
3. If signatures are failing across all events, the webhook signing secret may be compromised or rotated by Resend without notice.

### Remediation

**For duplicate/replay attacks:**
- The system deduplicates by `event_id` automatically. High duplicate volume is noisy but not harmful.
- If volume is excessive, temporarily rate-limit the webhook endpoint or block the source IP at the edge (Vercel firewall or Cloudflare).

**For signature verification failures:**
1. Obtain the current webhook signing secret from the Resend dashboard.
2. Update the secret via the app's secret provider:
   ```sh
   # Re-save the Resend connection (which includes webhook secret refresh)
   curl -X POST https://<app>/api/connections/resend \
     -H "Authorization: Bearer <token>" \
     -H "Content-Type: application/json" \
     -d '{"apiKey":"<current-api-key>"}'
   ```
3. If the signing secret is a separate config, update it in environment variables:
   ```sh
   vercel env add RESEND_WEBHOOK_SECRET production
   ```

**For sustained abuse:**
- Enable Vercel Attack Challenge mode on the webhook path.
- Consider rotating the webhook endpoint URL if the path is compromised.

### Verification

1. Signature failures stop appearing in logs.
2. Webhook processing latency returns to normal (<500ms p95).
3. Duplicate rate returns to baseline:
   ```sql
   SELECT count(*) - count(DISTINCT event_id) AS duplicates
   FROM webhook_events
   WHERE created_at > now() - interval '1 hour';
   -- Should be near 0 under normal conditions
   ```

---

## Cross-References

- [Observability spec](../specs/ops/observability.md) — logging, alerting, metrics
- [Staging readiness checklist](staging-readiness.md) — pre-production gates
- [Staging readiness report](staging-readiness-report-2026-02-07.md) — current pass/fail state

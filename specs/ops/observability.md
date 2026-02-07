# Observability Spec

## Overview

Logging, monitoring, alerting, and operational runbooks for HogCaster.

**Single-tenant:** No org-level log scoping needed. All metrics are instance-global.

## Structured Logging

### Format

All logs are JSON-structured for easy parsing by log aggregation tools:

```json
{
  "level": "info",
  "message": "Broadcast send initiated",
  "timestamp": "2026-02-04T12:00:00Z",
  "broadcastId": "bc_456",
  "recipientCount": 500,
  "requestId": "req_abc"
}
```

### Log Levels

| Level | Usage |
|-------|-------|
| `error` | Unrecoverable failures, data integrity issues |
| `warn` | Degraded service, rate limiting, partial failures |
| `info` | Key business events (broadcast sent, connection created, webhook processed) |
| `debug` | Detailed flow tracing (only in development) |

### PII Handling

- **Never log:** API keys, passwords, encryption keys, full JWTs
- **Redact:** Email addresses in production logs (log as `u***@example.com`)
- **Allowed:** broadcast IDs, user IDs, event types, counts

### Logger Implementation

```typescript
// src/lib/logger.ts
import { config } from './config';

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

function log(level: LogLevel, message: string, context?: Record<string, unknown>) {
  if (LEVELS[level] < LEVELS[config.LOG_LEVEL]) return;

  const entry = {
    level,
    message,
    timestamp: new Date().toISOString(),
    ...context,
  };

  console.log(JSON.stringify(entry));
}

export const logger = {
  debug: (msg: string, ctx?: Record<string, unknown>) => log('debug', msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => log('info', msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => log('warn', msg, ctx),
  error: (msg: string, ctx?: Record<string, unknown>) => log('error', msg, ctx),
};
```

### Request Correlation IDs

Every incoming HTTP request is assigned a unique `requestId` (UUID v4) to enable tracing a single request across all log entries. This is essential for debugging issues in production, where multiple requests may be processed concurrently.

- The `requestId` is generated in middleware and attached to the request context before any handler executes.
- All log entries produced within that request automatically include the `requestId` field.
- For Inngest function runs, use the Inngest run ID as the correlation ID instead of generating a new UUID. This ties all logs for a background job to the run visible in the Inngest dashboard.
- Correlation IDs enable filtering all log entries for a single request or function run in the log aggregation tool (e.g., Vercel logs, Axiom, Better Stack).

```typescript
// src/routes/middleware/request-id.ts
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/types';

/**
 * Middleware that assigns a unique requestId and a request-scoped logger
 * to ctx. Runs first in the middleware stack so all subsequent middleware
 * and handlers can use ctx.requestId and ctx.logger.
 */
export async function requestIdMiddleware(
  req: Request,
  ctx: RequestContext,
  next: () => Promise<Response>
): Promise<Response> {
  const requestId = randomUUID();
  ctx.requestId = requestId;

  // Create a request-scoped logger that auto-includes requestId
  ctx.logger = {
    info: (msg: string, extra?: Record<string, unknown>) =>
      logger.info(msg, { requestId, ...extra }),
    warn: (msg: string, extra?: Record<string, unknown>) =>
      logger.warn(msg, { requestId, ...extra }),
    error: (msg: string, extra?: Record<string, unknown>) =>
      logger.error(msg, { requestId, ...extra }),
    debug: (msg: string, extra?: Record<string, unknown>) =>
      logger.debug(msg, { requestId, ...extra }),
  };

  ctx.logger.info('Request started', {
    method: req.method,
    path: new URL(req.url).pathname,
  });

  const response = await next();

  response.headers.set('x-request-id', requestId);
  return response;
}
```

For Inngest functions, the run ID is available on the function context and should be included in all log calls:

```typescript
// Inside an Inngest function
async ({ event, step, runId }) => {
  logger.info('Function started', { inngestRunId: runId, broadcastId: event.data.broadcastId });
  // All subsequent logs include inngestRunId for correlation
};
```

### PII Redaction

Email addresses must be masked in production logs. Use the `redactEmail` utility in log context:

```typescript
// src/lib/logger.ts (addition)
export function redactEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const visible = local.slice(0, 1);
  return `${visible}***@${domain}`;
}

// Usage in log context
logger.info('Webhook processed', {
  email: redactEmail(recipientEmail),  // "j***@example.com"
  broadcastId: broadcast.id,
  eventType: 'email.delivered',
});
```

The `redactEmail` function is applied automatically by the logger when `config.LOG_LEVEL` is not `debug`. In debug mode (local development), full email addresses are logged for troubleshooting.

## Production Platform

### v1.0: Vercel Built-in Logging

Vercel captures all `console.log()` output from serverless functions automatically. Structured JSON logs from the logger are captured and searchable in the Vercel dashboard.

| Feature | Vercel Free Tier | Notes |
|---------|-----------------|-------|
| Log retention | 1 hour | Sufficient for real-time debugging |
| Log streaming | Real-time tail | Via `vercel logs --follow` |
| Function logs | All serverless invocations | Includes cold start metrics |

### Persistent Log Storage (Optional)

For longer log retention, configure a Vercel Log Drain to an external provider:

| Provider | Integration | Cost | Recommended For |
|----------|------------|------|-----------------|
| Better Stack (Logtail) | Vercel native integration | Free tier available | Best free option |
| Axiom | Vercel native integration | Free tier available | Good query language |
| Datadog | Vercel native integration | Paid | Enterprise needs |

Log drains are configured via the Vercel dashboard (Settings > Log Drains) and require no code changes — they consume the same structured JSON logs.

### Inngest Dashboard

Inngest provides built-in monitoring for background functions (no setup needed):

- Function run history and status
- Step-level execution details
- Failure rates and retry tracking
- Queue depth and throughput

Access via: Inngest Cloud dashboard or `inngest-cli` dev server locally.

#### Inngest Step-Level Instrumentation

Inngest provides built-in observability for each step within a function run. Each `step.run()` call is individually visible in the Inngest dashboard with its duration, input, output, and error details. This means you get per-step tracing out of the box without any additional instrumentation.

For custom instrumentation within steps, use the logger with the Inngest run ID to correlate application logs with the Inngest dashboard:

```typescript
logger.info('Batch processing', {
  inngestRunId: event.runId,
  broadcastId: event.data.broadcastId,
  batchIndex: event.data.batchIndex
});
```

Failed steps show the error message and stack trace directly in the Inngest dashboard, making it straightforward to diagnose issues without searching through application logs.

Inngest's retry behavior is also visible in the dashboard: you can see how many times a step was retried, the delay between retries, and the error that triggered each retry. This is particularly useful for diagnosing intermittent failures with external APIs (Resend, PostHog).

### Supabase Dashboard

Supabase provides built-in database monitoring (no setup needed):

- Query performance (pg_stat_statements)
- Connection pool utilization
- Storage usage per table
- Realtime subscription metrics

## External API Monitoring

### Resend API Quota Tracking

Track Resend's rate limit headers on every API response:

```typescript
// After each Resend API call
function trackResendQuota(response: Response) {
  const remaining = response.headers.get('X-RateLimit-Remaining');
  const limit = response.headers.get('X-RateLimit-Limit');
  const reset = response.headers.get('X-RateLimit-Reset');

  if (remaining !== null) {
    logger.info('Resend API quota', {
      remaining: parseInt(remaining),
      limit: parseInt(limit || '0'),
      resetAt: reset,
    });

    // Alert if approaching limit
    if (parseInt(remaining) < 10) {
      logger.warn('Resend API quota low', { remaining, limit });
    }
  }
}
```

### PostHog API Availability

Monitor PostHog API health with a simple circuit breaker pattern:

```typescript
// Track consecutive failures
let consecutiveFailures = 0;
const CIRCUIT_BREAKER_THRESHOLD = 5;
let circuitOpen = false;
let circuitOpenedAt: Date | null = null;
const CIRCUIT_RESET_MS = 60_000; // 1 minute

function onPostHogSuccess() {
  consecutiveFailures = 0;
  if (circuitOpen) {
    circuitOpen = false;
    logger.info('PostHog circuit breaker closed (recovered)');
  }
}

function onPostHogFailure(error: PostHogError) {
  consecutiveFailures++;
  if (consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD && !circuitOpen) {
    circuitOpen = true;
    circuitOpenedAt = new Date();
    logger.error('PostHog circuit breaker opened', {
      consecutiveFailures,
      lastError: error.message,
    });
  }
}

function isPostHogAvailable(): boolean {
  if (!circuitOpen) return true;
  // Auto-reset after timeout
  if (Date.now() - circuitOpenedAt!.getTime() > CIRCUIT_RESET_MS) {
    logger.info('PostHog circuit breaker half-open (testing)');
    return true; // Allow one request through
  }
  return false;
}
```

> **Serverless caveat:** This in-memory circuit breaker resets across Vercel function invocations. For v1.0, this is acceptable — it provides protection within a single invocation's retry loop. For v1.1+, consider persisting circuit state in Upstash Redis for cross-invocation protection.

### Webhook Processing Metrics

Track webhook processing for operational visibility:

```typescript
// Log on every webhook
logger.info('Webhook processed', {
  eventType: event.type,
  emailId: event.data.emailId,
  processingTimeMs: Date.now() - startTime,
  isDuplicate: false,
});

// Track failure modes
logger.warn('Webhook processing failed', {
  eventType: event.type,
  failureReason: 'signature_invalid' | 'payload_parse_error' | 'database_error',
  emailId: event.data?.emailId,
});
```

## Broadcast Send Flow Logging

Structured JSON log examples for each stage of the broadcast send flow:

### Send Initiation
```json
{ "level": "info", "message": "Broadcast send initiated", "broadcastId": "bc_456", "cohortId": "cohort_123" }
```

### Cohort Fetch
```json
{ "level": "info", "message": "Cohort members fetched", "broadcastId": "bc_456", "cohortId": "cohort_123", "memberCount": 5200, "fetchDurationMs": 1250 }
```

### Subscription Filtering
```json
{ "level": "info", "message": "Recipients filtered", "broadcastId": "bc_456", "totalMembers": 5200, "subscribed": 4800, "excluded": 400, "excludedBreakdown": { "unsubscribed": 300, "bounced": 80, "complained": 20 } }
```

### Batch Fan-out
```json
{ "level": "info", "message": "Batch fan-out started", "broadcastId": "bc_456", "totalRecipients": 4800, "batchSize": 100, "totalBatches": 48 }
```

### Batch Completion
```json
{ "level": "info", "message": "Batch completed", "broadcastId": "bc_456", "batchIndex": 5, "sent": 98, "failed": 2, "durationMs": 850 }
```

### Send Completion
```json
{ "level": "info", "message": "Broadcast send completed", "broadcastId": "bc_456", "status": "sent", "totalSent": 4780, "totalFailed": 20, "durationMs": 45000 }
```

### Subscription Status Change Logging

Log all subscription status changes for audit trail:

```json
{ "level": "info", "message": "Subscription status changed", "email": "j***@example.com", "previousStatus": "subscribed", "newStatus": "bounced", "reason": "hard_bounce", "broadcastId": "bc_456" }
```

```json
{ "level": "info", "message": "Subscription status changed", "email": "u***@example.com", "previousStatus": "subscribed", "newStatus": "unsubscribed", "reason": "user_request" }
```

### Connection Setup Validation Logging

```json
{ "level": "info", "message": "PostHog connection validated", "instanceUrl": "https://us.posthog.com", "projectId": "12345", "cohortCount": 8 }
```

```json
{ "level": "warn", "message": "Resend connection validation failed", "error": "No verified domains found", "domainCount": 1 }
```

## Key Metrics

### Business Metrics

| Metric | Source | Importance |
|--------|--------|-----------|
| Send success rate | `broadcast_sends` status counts | Critical |
| Bounce rate | `broadcast_sends` bounced / total | Critical |
| Complaint rate | `broadcast_sends` complained / total | Critical |
| Open rate | `broadcast_sends` opened / delivered | Informational |
| Click rate | `broadcast_sends` clicked / delivered | Informational |
| Unsubscribe rate | `subscriptions` status changes | Warning |

### Operational Metrics

| Metric | Source | Importance |
|--------|--------|-----------|
| API response time (p50, p95, p99) | Application logs or hosting platform | Warning |
| Webhook processing latency | Log timestamps | Warning |
| Inngest function failure rate | Inngest dashboard | Critical |
| Database connection pool utilization | Supabase dashboard | Warning |
| Rate limit hits (429 responses) | Application logs | Informational |

## Health Check Endpoint

```
GET /api/health
```

Returns:
```json
{
  "status": "healthy",
  "version": "1.0.0",
  "timestamp": "2026-02-04T12:00:00Z",
  "checks": {
    "database": "ok",
    "posthog": "ok | degraded | unconfigured",
    "resend": "ok | degraded | unconfigured"
  }
}
```

Health check verifies:
1. **Database** — lightweight query: `SELECT 1` (required; if this fails, status is `"unhealthy"`)
2. **PostHog** — list cohorts with `limit=1` (3s timeout). Returns `"ok"` if successful, `"degraded"` if the API call fails/times out, `"unconfigured"` if no PostHog connection exists yet.
3. **Resend** — list domains (3s timeout). Returns `"ok"` if successful, `"degraded"` if the API call fails/times out, `"unconfigured"` if no Resend connection exists yet.

If external APIs fail, health returns `"status": "healthy"` with degraded checks — the app still works for draft creation and configuration. Only database failure makes the status `"unhealthy"`.

## Alerting Rules

### Critical Alerts (Immediate Action)

| Alert | Condition | Action |
|-------|-----------|--------|
| Broadcast failure | `broadcasts.status = 'failed'` | Investigate Inngest logs, check Resend status |
| High bounce rate | Bounce rate > 5% for a single broadcast | Pause sending, review cohort quality |
| High complaint rate | Complaint rate > 0.1% for a single broadcast | Pause sending, review content |
| Vault decryption failure | Error reading from `vault.decrypted_secrets` | Check Supabase Vault configuration |

### Warning Alerts (Review Within 24h)

| Alert | Condition | Action |
|-------|-----------|--------|
| Elevated error rate | > 1% of API requests return 500 | Review error logs |
| Webhook processing backlog | Unprocessed webhooks > 1000 | Check Inngest queue, Resend status |
| Rate limit saturation | > 50% of requests hitting rate limits | Consider increasing limits |
| Database approaching capacity | > 80% storage used | Plan data purge or upgrade |

### Alerting Implementation (v1.0)

For v1.0, alerting uses a minimal but functional approach:

| Channel | Setup | What It Covers |
|---------|-------|---------------|
| Vercel Dashboard | Built-in | Function errors, deployment failures |
| Vercel Log Streaming | `vercel logs --follow` | Real-time error monitoring |
| Inngest Dashboard | Built-in | Function failures, retry exhaustion |
| Email (via Vercel) | Vercel notification settings | Deployment failures, domain issues |

### Minimal Automated Alerting (v1.0)

Three zero-cost alerting mechanisms provide basic coverage beyond the dashboard-based monitoring above:

1. **Vercel Log Drain → External Service:** Configure a Log Drain (Settings → Log Drains) to Axiom (free tier) or Better Stack (free tier) for >1hr log retention and basic alerting on error patterns. No code changes required.

2. **External Uptime Monitor:** Set up a free uptime monitor (e.g., Better Stack free tier) to ping `GET /api/health` every 5 minutes. Alerts via email if the health endpoint is unreachable or returns non-200.

3. **Inngest Failure Webhook → Email Notification:** Inngest Cloud natively supports failure notifications. In Inngest Dashboard → Settings → Notifications, configure email alerts for function failure events. This covers `send-broadcast` and `send-batch` exhausting all retries.

**Future (v1.1+):** Integrate with Slack webhooks or PagerDuty for proactive alerting on critical conditions.

### Error Tracking (v1.1+ Consideration)

For v1.0, structured error logging with JSON output and log drains is sufficient for the single-tenant use case. The operator can search for `"level": "error"` in the log aggregation tool to find and investigate errors.

For v1.1+, consider adding [Sentry](https://sentry.io) or a similar error tracking service to gain capabilities beyond what structured logging provides:

- **Automatic error grouping and deduplication** — Sentry groups identical errors together, so you see "this error happened 47 times" rather than 47 individual log entries. This dramatically reduces noise when a systemic issue occurs (e.g., Resend API goes down).
- **Stack trace capture with source maps** — Production JavaScript is minified; Sentry can ingest source maps to show original TypeScript file names and line numbers in stack traces.
- **Release tracking** — Tag errors with the git SHA or deployment version to identify which deploy introduced a bug. Sentry can show "this error first appeared in release abc123."
- **Performance monitoring (transaction tracing)** — Trace the full lifecycle of a request or Inngest function run, with timing breakdowns for database queries, API calls, and rendering.

Integration would be straightforward with the Sentry Next.js SDK:

```typescript
// sentry.server.config.ts
import * as Sentry from '@sentry/nextjs';

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 0.1, // Sample 10% of transactions for performance monitoring
  environment: process.env.VERCEL_ENV || 'development',
});
```

Once initialized, Sentry automatically captures unhandled exceptions and unhandled promise rejections from both API routes and Inngest functions. No additional try/catch wrappers are needed.

Sentry has a generous free tier (5,000 errors/month and 10,000 performance transactions/month) that is well within HogCaster's expected scale for a single-tenant deployment.

## Data Retention

| Table | Retention | Purge Strategy | Rationale |
|-------|-----------|----------------|-----------|
| `broadcast_sends` | 90 days | Scheduled purge job | Historical send data; stats aggregated in `broadcasts` |
| `webhook_events` | 30 days | Scheduled purge job | Only needed for deduplication window |
| `soft_bounces` | 30 days | Scheduled purge job | Only needed for threshold calculation |
| `broadcasts` | Indefinite | Manual | Core business data |
| `subscriptions` | Indefinite | Manual | Active state data |

### Purge Job

Implemented as an Inngest cron function:

```typescript
export const purgeExpiredData = inngest.createFunction(
  { id: 'purge-expired-data' },
  { cron: '0 3 * * *' }, // Daily at 3 AM UTC
  async ({ step }) => {
    await step.run('purge-webhook-events', async () => {
      await db.query("DELETE FROM webhook_events WHERE processed_at < now() - interval '30 days'");
    });

    await step.run('purge-soft-bounces', async () => {
      await db.query("DELETE FROM soft_bounces WHERE bounced_at < now() - interval '30 days'");
    });

    await step.run('purge-broadcast-sends', async () => {
      await db.query("DELETE FROM broadcast_sends WHERE created_at < now() - interval '90 days'");
    });
  }
);
```

## Operational Runbooks

### Stuck Broadcast (status = 'sending' for > 1 hour)

1. Check Inngest dashboard for the `send-broadcast` function run
2. If function is stuck: check for rate limiting or API errors in step logs
3. If function completed but status not updated: manually update `broadcasts.status` to `sent` or `failed`
4. If function failed: check `onFailure` handler execution, retry if needed

### Webhook Processing Backlog

1. Check Inngest dashboard for `process-webhook` function queue depth
2. If Resend is sending too many webhooks: expected during large broadcasts, will drain naturally
3. If processing is failing: check for invalid signatures (key rotation?) or payload format changes
4. Temporary: increase Inngest concurrency limits

### Supabase Vault Key Issues

1. Verify Vault is enabled: `SELECT count(*) FROM vault.secrets;`
2. Check if secrets exist: `SELECT id, name FROM vault.secrets;`
3. Test decryption: `SELECT id, name FROM vault.decrypted_secrets LIMIT 1;`
4. If decryption fails: check pgsodium extension status, contact Supabase support

### High Bounce Rate Investigation

1. Check which broadcast triggered the alert
2. Review cohort composition — are email addresses stale?
3. Check if the sending domain has deliverability issues (Resend dashboard)
4. If systematic: pause sending and investigate domain reputation
5. Consider enabling double opt-in for new subscriptions

### Database Storage Growth

1. Check table sizes: `SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) FROM pg_class WHERE relkind='r' ORDER BY pg_total_relation_size(oid) DESC LIMIT 10;`
2. Run manual purge for tables exceeding retention policy
3. If `broadcast_sends` is largest: consider reducing retention from 90 to 60 days
4. Upgrade Supabase plan if needed

## See Also

- [Deployment Spec](./deployment.md) — environment setup and CI/CD
- [Data Schema Spec](../data/schema.md) — table definitions and retention annotations
- [Inngest Functions Spec](../modules/inngest-functions.md) — background job details
- [Security Spec](../auth/security.md) — PII handling requirements
- [Testing Strategy](../testing/strategy.md) — testing logging output
- [Webhook Processor Spec](../modules/webhook-processor.md) — webhook monitoring

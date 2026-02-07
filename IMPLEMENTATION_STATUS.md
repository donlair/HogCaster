# HogCaster Implementation Status

As of **February 7, 2026**.

## Phase Matrix

| Phase | Status | Notes |
|---|---|---|
| 1. Foundation + Baseline Security | Done | Scaffolding, split migrations, health, auth, CSRF, rate-limit middleware implemented. |
| 2. Secrets + Connection Management | Done | Secret provider abstraction (Vault + encrypted DB fallback), PostHog/Resend connection handlers implemented. |
| 3. Audiences & Subscriptions | Done | Subscription manager and cohort routes implemented with tests. |
| 4. Compose, Validation, Compliance Gates | Done | Email renderer, broadcast CRUD/stats/preview, compliance preflight route and send gating in place. |
| 5. Send Pipeline (1M+ Ready) | In Progress | Streaming orchestrator and claim-based worker are implemented; further hardening needed for retries/backoff/non-retriable classifications and high-scale operational validation. |
| 6. Tracking, Webhooks, Retention | Done (Core) | Webhook processor, event forwarding, unsubscribe flow, and retention purge function implemented. |
| 7. UI (HTMX) | Done (Scaffold) | Core pages/routes exist; functional coverage is present, but UX polish remains optional. |
| 8. Integration, Scale, Readiness | In Progress | Local E2E and DB load profiling are in place; staging e2e, soak validation, and runbook drills remain. |

## What Is Working Now

- Auth lifecycle endpoints (`signup`, `login`, `logout`, `reset-password`)
- Connections setup and status endpoints for PostHog and Resend
- Subscription and cohort APIs
- Broadcast create/update/delete, preview, stats, preflight, send trigger
- Inngest endpoints and registered functions:
  - `send-broadcast` (streaming + checkpoints)
  - `send-batch` (claim-based send processing)
  - `purge-expired-data` (retention)
- Webhook processing and unsubscribe handling
- Linting via Biome and test suite via Vitest
- Durable API rate limiting via Upstash REST (with in-memory fallback)
- Playwright E2E suite passes locally against running app + configured secrets
- DB-backed send-batch load profiler (`bun run test:load:db`)

## Remaining for Production Readiness

1. Staging end-to-end integration flow with real local-equivalent dependencies and repeatable pass criteria.
2. 1M+ soak validation and contention profiling for queue claims and DB hotspots in staging.
3. Operational runbooks and drills:
   - secret backend outage/fallback
   - secret rotation
   - stuck broadcast recovery
   - webhook abuse/replay response
4. Send-worker retry/backoff and non-retriable error policy hardening under staging fault-injection.

## References

- `/Users/donlair/Projects/email/docs/load-calibration.md`
- `/Users/donlair/Projects/email/docs/staging-readiness.md`

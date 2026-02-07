# HogCaster Implementation Status

As of **February 7, 2026**.

## Phase Matrix

| Phase | Status | Notes |
|---|---|---|
| 1. Foundation + Baseline Security | Done | Scaffolding, split migrations, health, auth, CSRF, rate-limit middleware implemented. |
| 2. Secrets + Connection Management | Done | Secret provider abstraction (Vault + encrypted DB fallback), PostHog/Resend connection handlers implemented. |
| 3. Audiences & Subscriptions | Done | Subscription manager and cohort routes implemented with tests. |
| 4. Compose, Validation, Compliance Gates | Done | Email renderer, broadcast CRUD/stats/preview, compliance preflight route and send gating in place. |
| 5. Send Pipeline (1M+ Ready) | Done (Core) | Streaming orchestrator, claim-based worker, retry hardening (RetryAfterError, NonRetriableError, onFailure), bulk RPC, 10-test integration suite, and APP_URL validation complete. |
| 6. Tracking, Webhooks, Retention | Done (Core) | Webhook processor, event forwarding, unsubscribe flow, and retention purge function implemented. |
| 7. UI (HTMX) | Done (Scaffold) | Core pages/routes exist; functional coverage is present, but UX polish remains optional. |
| 8. Integration, Scale, Readiness | In Progress | Local E2E, DB load profiling, operational runbooks, and staging pass gates are in place; staging e2e runs, soak validation, and drill execution remain. |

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
- Error classification in send worker:
  - `RetryAfterError` for 429 rate limits (respects `retry-after` header)
  - `NonRetriableError` for idempotency key errors and missing broadcasts
  - `onFailure` dead-letter handler marks stuck `processing` rows `failed`
- Bulk RPC `update_sent_broadcast_sends` replaces sequential DB calls
- 10-test integration suite (`__tests__/integration/send-pipeline.test.ts`):
  happy paths, error classification, status rollback, finalization under failure
- Playwright E2E suite passes locally against running app + configured secrets
- DB-backed send-batch load profiler (`bun run test:load:db`)
- Diagnostic logging in all error catch paths (no more silent failures)
- `APP_URL` required at runtime — prevents broken unsubscribe links in production
- Secret provider unit tests (Vault + encrypted DB fallback)

## Remaining for Production Readiness

1. Staging end-to-end integration flow with real local-equivalent dependencies and repeatable pass criteria.
2. 1M+ soak validation and contention profiling for queue claims and DB hotspots in staging.
3. Operational drill execution (runbooks are documented in `docs/operational-runbooks.md`; tabletop walkthroughs remain).

## References

- `/Users/donlair/Projects/email/docs/load-calibration.md`
- `/Users/donlair/Projects/email/docs/staging-readiness.md`
- `/Users/donlair/Projects/email/__tests__/integration/send-pipeline.test.ts`
- `/Users/donlair/Projects/email/docs/staging-readiness-report-2026-02-07.md`
- `/Users/donlair/Projects/email/docs/operational-runbooks.md`
- `/Users/donlair/Projects/email/docs/staging-pass-gates.md`

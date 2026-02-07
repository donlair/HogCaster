# Staging Readiness Checklist

As of **February 7, 2026**.

Use this checklist before production rollout.

Companion template:

- [Staging Readiness Report (2026-02-07)](staging-readiness-report-2026-02-07.md)

## 1) Environment Baseline

- [ ] Staging uses the same migration set as local and production.
- [ ] `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set.
- [ ] Inngest flow-control env vars are explicitly set:
  - `INNGEST_SEND_BATCH_CONCURRENCY`
  - `INNGEST_SEND_BATCH_THROTTLE_LIMIT`
  - `INNGEST_SEND_BATCH_THROTTLE_PERIOD`
- [ ] Resend and PostHog staging credentials are valid and testable.

## 2) E2E Pass Gates

Full pass gate definitions and automated runner: [Staging Pass Gates](staging-pass-gates.md)

Run `bun run test:e2e:ci` in staging-configured environment.

Pass criteria:

- [ ] 3 consecutive runs pass with zero unexpected failures.
- [ ] App-flow E2E covers: login -> preflight -> send path.
- [ ] Webhook E2E covers valid signature acceptance and duplicate detection.
- [ ] Resend E2E test-mode send succeeds.

## 3) Throughput and Contention Gates

Run DB load profile:

```sh
LOAD_DB_CONFIRM=yes bun run test:load:db
```

Pass thresholds (initial):

- [ ] Queue drain completes with `pending=0` and `processing=0`.
- [ ] Claim p95 <= `150ms`.
- [ ] Update p95 <= `500ms`.
- [ ] Throughput is stable across 3 runs (variation <= 20%).

## 4) Failure and Recovery Gates

- [x] Retryable provider failures requeue rows to `pending` (regular `Error` for network/5xx/concurrent idempotent). *(integration test: mixed-success partial batch failure)*
- [x] Rate-limited (429) failures throw `RetryAfterError` with correct delay from `retry-after` header. *(integration test: rate-limit revert-to-pending)*
- [x] Idempotency errors (`IDEMPOTENCY_KEY_INVALID`, `IDEMPOTENT_REQUEST_MISMATCH`) throw `NonRetriableError` and mark rows `failed`. *(integration test: non-retryable idempotency error)*
- [ ] Missing broadcast throws `NonRetriableError` (no wasted retries).
- [x] `onFailure` handler fires after retry exhaustion and marks stuck `processing` rows as `failed`. *(integration test: onFailure handler)*
- [x] No permanent stuck `processing` rows after run completion. *(integration test: onFailure finalizes broadcast)*
- [x] Broadcast status transitions are consistent with queue state (finalize fires after failure handler). *(integration tests: finalization timing, onFailure handler, idempotency error)*
- [ ] `retries: 3` config confirmed in Inngest dashboard (4 total attempts).

Integration test suite: `__tests__/integration/send-pipeline.test.ts` (10 tests, all passing).

## 5) Operational Drill Gates

- [ ] Secret backend fallback drill executed.
- [ ] Stuck-broadcast recovery drill executed.
- [ ] Webhook replay/abuse drill executed.
- [ ] On-call runbook links are available and current. Runbook reference: [Operational Runbooks](operational-runbooks.md)

## 6) Rollback Criteria

Rollback immediately if any of the following occur during pilot:

- [ ] sustained webhook signature failures
- [ ] claim p95 > `300ms` for 15+ minutes
- [ ] repeated stuck `processing` rows after retries
- [ ] unexpected spike in failed/non-retryable send classifications

Rollback actions:

1. Pause new sends.
2. Reduce `INNGEST_SEND_BATCH_CONCURRENCY`.
3. Reduce `INNGEST_SEND_BATCH_THROTTLE_LIMIT`.
4. Triage DB contention and retry/error distribution.
5. Resume only after 2 clean verification runs.

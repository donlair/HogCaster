# Staging Readiness Report (2026-02-07)

Scope: initial readiness snapshot and execution template for staging go/no-go.

Reference checklist:

- `/Users/donlair/Projects/email/docs/staging-readiness.md`

## Summary

- Decision: `PENDING`
- Reviewer:
- Environment: local (macOS, Bun)
- Notes: Production readiness artifacts created. Gate 1 (unit/integration tests) passes. Typecheck and lint have pre-existing errors in test files (not new code). Gates 2-3 require staging infra (Playwright browsers, database).

## Production Readiness Artifacts Added

| Artifact | Status | Notes |
|---|---|---|
| `bun run typecheck` script | ADDED | Pre-existing type errors in test files (vitest mock types, inngest throttle period literal) |
| `.github/workflows/ci.yml` | ADDED | quality (lint+typecheck) → test pipeline |
| `scripts/validate-env.sh` | ADDED | Checks 8 required env vars |
| `scripts/smoke-test.sh` | ADDED | 4 HTTP checks: health, auth, webhook, static |
| `vercel.json` (hardened) | UPDATED | @vercel/bun runtime, rewrites, security headers, inngest function config |
| Middleware unit tests (4 new) | ADDED | auth, security-headers, cors, csrf — 15 new test cases |

## Gate 1 Results

| Suite | Files | Tests | Result |
|---|---:|---:|---|
| Unit tests | 20 | 82 | PASS |
| Integration tests | 14 | 43 | PASS |
| **Total** | **34** | **125** | **PASS** |

## 1) Environment Baseline

| Gate | Status | Evidence |
|---|---|---|
| Migrations aligned across environments | TODO | |
| Upstash env vars configured | TODO | |
| Inngest flow-control env vars set | TODO | |
| Resend/PostHog staging creds validated | TODO | |

## 2) E2E Pass Gates

Target command:

```sh
bun run test:e2e:ci
```

| Run | Result | Notes |
|---|---|---|
| 1 | TODO | |
| 2 | TODO | |
| 3 | TODO | |

Gate result: `TODO`

## 3) Throughput and Contention Gates

Target command:

```sh
LOAD_DB_CONFIRM=yes bun run test:load:db
```

### Current Local Baseline (for comparison only)

| Profile | Throughput | Claim p95 | Update p95 |
|---|---:|---:|---:|
| 100k, workers=10 | 5946.36 rows/sec | 23.47ms | 304.19ms |
| 100k, workers=20 | 6273.53 rows/sec | 239.24ms | 261.59ms |

### Staging Run Results

| Run | Throughput | Claim p95 | Update p95 | Queue Drain (`pending=0, processing=0`) |
|---|---:|---:|---:|---|
| 1 | TODO | TODO | TODO | TODO |
| 2 | TODO | TODO | TODO | TODO |
| 3 | TODO | TODO | TODO | TODO |

Gate result: `TODO`

## 4) Failure and Recovery Gates

| Gate | Status | Evidence |
|---|---|---|
| Retryable provider failures requeue to `pending` | PASS | `send-pipeline.test.ts` "mixed success: partial Resend failure" |
| Rate-limited (429) throws `RetryAfterError` with correct delay | PASS | `send-pipeline.test.ts` "rate limit (429) reverts sends to pending" |
| Idempotency errors throw `NonRetriableError`, mark rows `failed` | PASS | `send-pipeline.test.ts` "non-retryable idempotency error marks sends failed" |
| Missing broadcast throws `NonRetriableError` | TODO | |
| `onFailure` handler marks stuck `processing` rows `failed` | PASS | `send-pipeline.test.ts` "onFailure handler marks processing rows failed and finalizes" |
| No stuck `processing` rows after completion | PASS | `send-pipeline.test.ts` onFailure + finalization timing tests |
| Broadcast status transitions consistent (finalize after failure) | PASS | `send-pipeline.test.ts` finalization timing, onFailure, idempotency error tests |
| `retries: 3` confirmed in Inngest dashboard | TODO | |

## 5) Operational Drill Gates

| Drill | Status | Evidence |
|---|---|---|
| Secret backend fallback | TODO | |
| Stuck broadcast recovery | TODO | |
| Webhook replay/abuse response | TODO | |
| On-call runbook links current | TODO | |

## 6) Rollback Criteria Check

If any are triggered during pilot, set decision to `NO-GO` and roll back:

- sustained webhook signature failures
- claim p95 > 300ms for 15+ minutes
- repeated stuck `processing` rows after retries
- spike in non-retryable send failures

Triggered during staging validation: `TODO`

## Final Decision

- Decision: `TODO` (`GO` / `NO-GO`)
- Approved by:
- Date:
- Follow-up actions:


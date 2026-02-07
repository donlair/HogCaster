# Staging Readiness Report (2026-02-07)

Scope: initial readiness snapshot and execution template for staging go/no-go.

Reference checklist:

- `/Users/donlair/Projects/email/docs/staging-readiness.md`

## Summary

- Decision: `PENDING`
- Reviewer:
- Environment:
- Notes:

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
| Retryable provider failures requeue to `pending` | TODO | |
| Non-retryable provider failures mark `failed` | TODO | |
| No stuck `processing` rows after completion | TODO | |
| Broadcast status transitions consistent | TODO | |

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


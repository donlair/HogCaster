# Staging Pass Gates

Automated and manual gates that must pass before proceeding to production. Run gates in order — a failure at any gate blocks all subsequent gates.

See also: [Staging Readiness Checklist](staging-readiness.md) for the full pre-production checklist.

---

## Gate 1: Unit & Integration Tests

**Command:**
```sh
bun run test
```

**Pass criteria:**
- 0 test failures
- All test suites exit with code 0

---

## Gate 2: End-to-End Tests (3 Consecutive Runs)

**Command:**
```sh
bun run test:e2e:ci
```

**Pass criteria:**
- 3 consecutive runs with 0 unexpected failures
- Covers: login → preflight → send path
- Covers: webhook signature acceptance and duplicate detection
- Covers: Resend test-mode send

---

## Gate 3: DB Load Profile

**Command:**
```sh
LOAD_DB_CONFIRM=yes bun run test:load:db
```

**Pass criteria (from staging-readiness.md):**
- Queue drain completes with `pending=0` and `processing=0`
- Claim p95 ≤ 150ms
- Update p95 ≤ 500ms
- Throughput stable across 3 runs (variation ≤ 20%)

---

## Gate 4: Manual Verification

- [ ] Inngest dashboard shows `retries: 3` config (4 total attempts)
- [ ] Missing broadcast throws `NonRetriableError`
- [ ] Environment baseline items from staging-readiness.md section 1 are confirmed

---

## Automated Gate Runner

Use `scripts/staging-gates.sh` to run gates 1-3 automatically:

```sh
./scripts/staging-gates.sh
```

The script exits non-zero on any gate failure and prints a summary.

---

## Go / No-Go Decision Matrix

| Gate | Result | Blocker? |
|------|--------|----------|
| 1. Unit & Integration Tests | PASS / FAIL | Yes — must be PASS |
| 2. E2E (3 consecutive) | PASS / FAIL | Yes — must be PASS |
| 3. DB Load Profile | PASS / FAIL | Yes — must be PASS |
| 4. Manual Verification | PASS / FAIL | Yes — must be PASS |

**Decision:** All gates PASS → **GO**. Any gate FAIL → **NO-GO**.

---

## Failure Protocol

1. Do not proceed to production.
2. Capture full output of the failing gate (stdout + stderr).
3. Investigate and fix the root cause.
4. Re-run **all gates from Gate 1** — partial re-runs are not accepted.
5. Record the failure and fix in the [staging readiness report](staging-readiness-report-2026-02-07.md).

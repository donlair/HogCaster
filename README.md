# HogCaster

A single-tenant email broadcast system that connects **PostHog cohorts** to **Resend** for targeted email delivery, with **Inngest** for reliable background job orchestration.

> **Project status (March 9, 2026):** Core platform, APIs, and send pipeline are feature-complete with full error-path hardening. The repo now targets Node.js 22 + `pnpm`, uses Varlock for environment loading/validation, and deploys on Vercel's Node runtime. Remaining work is staging validation (E2E pass gates, 1M+ soak profiling) and operational drills.

## Architecture

See [specs/README.md](specs/README.md) for the full system architecture diagram, module dependency graph, and reading guide.

## Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Runtime | [Node.js 22+](https://nodejs.org/) | HTTP server, TypeScript execution |
| Database | [Supabase](https://supabase.com) (Postgres) | Data storage, auth, encryption (Vault) |
| Email | [Resend](https://resend.com) | Transactional email delivery |
| Cohorts | [PostHog](https://posthog.com) | Cohort management, person data |
| Jobs | [Inngest](https://inngest.com) | Background job orchestration, fan-out |
| Hosting | [Vercel](https://vercel.com) | Serverless deployment (Node runtime) |
| UI | HTMX + server-rendered HTML | No frontend build step |

## Directory Overview

```
hogcaster/
├── api/            Vercel serverless entry points
├── src/            Application source code
│   ├── modules/    Core business logic (DI-wired)
│   ├── endpoints/  HTTP endpoint adapters (public + private)
│   ├── pages/      Server-rendered HTML pages
│   ├── routes/     Shared HTTP dispatcher + middleware + schemas
│   ├── inngest/    Background job definitions
│   └── lib/        Shared utilities, config, types
├── public/         Static assets (HTMX, CSS)
├── supabase/       Database migrations and config
├── specs/          Architecture specifications
├── research/       API research documents
├── references/     Reference materials
├── scripts/        Development, utility, and staging gate scripts
├── __tests__/      Integration tests
└── e2e/            End-to-end tests
```

## Specifications

All architecture decisions, module contracts, API conventions, and operational procedures are documented in [`specs/`](specs/README.md). Start there for a reading guide organized by role.

## Getting Started

See [specs/ops/deployment.md](specs/ops/deployment.md) for local development setup, environment variables, and deployment instructions.

### Rate Limiting Backend (Upstash)

Set these env vars to use durable Upstash-backed API rate limiting:

- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

If they are unset, the app falls back to in-memory rate limiting.

### Inngest Flow Control Tuning

`send-batch` flow-control defaults:

- `INNGEST_SEND_BATCH_CONCURRENCY=10`
- `INNGEST_SEND_BATCH_THROTTLE_LIMIT=5`
- `INNGEST_SEND_BATCH_THROTTLE_PERIOD=1s`

You can override these env vars per environment after load-calibration runs.

### Webhook Role

HogCaster uses a least-privilege `hogcaster_webhook` Postgres role for webhook and unsubscribe endpoints. To set it up:

1. Generate a JWT: `SUPABASE_JWT_SECRET=<secret> pnpm exec tsx scripts/generate-webhook-jwt.ts`
2. Set `SUPABASE_WEBHOOK_KEY` to the generated token in your environment

### Environment and Secrets

- `.env.schema` is the canonical env contract for the repo.
- Varlock loads local `.env` files and can resolve 1Password references.
- Use `OP_TOKEN` in hosted environments, or local 1Password desktop/CLI auth during development.
- Copy the values you need from `.env.schema` into `.env.local`.

### Daily Development Commands

```sh
pnpm install
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run test:e2e
```

### Local Development with Inngest

Run the app and Inngest dev server in separate terminals:

```sh
pnpm run dev
```

```sh
pnpm run dev:inngest
```

The Inngest dev server syncs functions from:

`http://localhost:3000/api/inngest`

### Sending a Test Email

To send a real test email through the full broadcast pipeline locally:

1. Start the app and Inngest dev server in separate terminals:
   ```sh
   pnpm run dev
   pnpm run dev:inngest
   ```
2. Verify Inngest synced functions by visiting http://localhost:8288 (should show 4 functions: `send-broadcast`, `send-batch`, `send-batch (failure)`, `purge-expired-data`)
3. Sign up a test user (first time only):
   ```sh
   curl -X POST http://localhost:3000/api/auth/signup \
     -H "Content-Type: application/json" \
     -d '{"email":"test@hogcaster.dev","password":"LocalTest!2026"}'
   ```
4. Log in and save session cookies:
   ```sh
   curl -X POST http://localhost:3000/api/auth/login \
     -H "Content-Type: application/json" \
     -d '{"email":"test@hogcaster.dev","password":"LocalTest!2026"}' \
     -c cookies.txt
   ```
5. Extract the CSRF token from `cookies.txt` — the `csrf_token` cookie value before the `.` separator (e.g., `288ff14c-bc92-41e6-af0f-b1d4aa3a48b9`)
6. Create a broadcast:
   ```sh
   curl -X POST http://localhost:3000/api/broadcasts \
     -b cookies.txt \
     -H "X-CSRF-Token: <csrf-token>" \
     -H "Content-Type: application/json" \
     -d '{"name":"Test","subject":"Test Email","bodyMarkdown":"# Hello\nTest email.","cohortId":"102814"}'
   ```
7. Send it (use the broadcast `id` from the response):
   ```sh
   curl -X POST http://localhost:3000/api/broadcasts/<id>/send \
     -b cookies.txt \
     -H "X-CSRF-Token: <csrf-token>"
   ```
8. Check status — should transition from `sending` to `sent`:
   ```sh
   curl http://localhost:3000/api/broadcasts/<id> -b cookies.txt
   ```

**Stuck broadcast recovery:** If a broadcast gets stuck in "sending" (e.g., Inngest was down), reset it back to draft:
```sh
curl -X POST http://localhost:3000/api/broadcasts/<id>/reset \
  -b cookies.txt \
  -H "X-CSRF-Token: <csrf-token>"
```

**Test cohort:** "Internal Users" (cohort `102814`) targets don.lair@gmail.com and davelair@gmail.com only — safe for testing.

### Current Implementation Coverage

- Auth (`/api/auth/*`) with first-admin bootstrap flow
- Secret provider abstraction with Supabase Vault and encrypted DB fallback
- Connections management for PostHog and Resend
- Subscriptions + cohorts APIs
- Broadcast CRUD, preview, stats, compliance preflight, send trigger
- Inngest send pipeline (hardened):
  - `send-broadcast` streaming orchestrator with run checkpoints
  - `send-batch` claim-based worker with `RetryAfterError`/`NonRetriableError` classification, `onFailure` dead-letter handler, bulk `update_sent_broadcast_sends` RPC
  - Integration test suite: 10 tests covering happy-path + error/edge cases (`__tests__/integration/send-pipeline.test.ts`)
- Webhooks, unsubscribe flow, retention purge function
- HTMX-backed page routes for auth/setup/settings/broadcasts/subscriptions
- Diagnostic logging in all error catch paths (no silent failures)
- `APP_URL` required at runtime (prevents broken unsubscribe links)
- Secret provider unit tests (Vault + encrypted DB fallback)
- Middleware unit tests (auth, security-headers, CORS, CSRF)
- Operational runbooks for secret outage, rotation, stuck broadcasts, webhook abuse
- Staging pass gate definitions with automated gate runner script

### CI/CD and Deployment

- **GitHub Actions** (`.github/workflows/ci.yml`): quality (lint + typecheck) then test jobs — all passing
- **TypeScript typecheck**: `pnpm run typecheck` via `tsc --noEmit`
- **Environment validation**: `scripts/validate-env.sh` validates the Varlock schema and active secret sources
- **Post-deployment smoke tests**: `scripts/smoke-test.sh` runs 4 HTTP checks (health, auth, webhook, static)
- **Vercel config**: hardened `vercel.json` with Node runtime defaults, `maxDuration: 30`, rewrites, and security headers

## Database Migrations

A single consolidated migration at `supabase/migrations/20260210000001_initial_schema.sql` contains all tables (hogcaster\_ prefixed), constraints, indexes, vault wrappers, application functions, triggers, RLS policies, and the webhook role.

Run locally with:

```sh
supabase db reset
```

Apply to remote with:

```sh
supabase db push
```

## Linting and Formatting

This project uses [Biome](https://biomejs.dev) for linting and formatting.

```sh
pnpm run lint
pnpm run lint:fix
pnpm run format
```

## Resend E2E Testing (Playwright)

This repo includes a Playwright E2E smoke test at `e2e/resend.e2e.spec.ts` for real Resend API validation.

Environment variables:

- `RESEND_E2E_API_KEY`: Resend API key for test mode
- `RESEND_E2E_FROM`: verified sender (for test mode)
- `RESEND_E2E_TO`: recipient test address (defaults to `delivered@resend.dev`)
- `E2E_APP_EMAIL`: app admin email for login-based API E2E
- `E2E_APP_PASSWORD`: app admin password for login-based API E2E
- `E2E_BROADCAST_ID`: existing broadcast to run preflight/send checks against
- `E2E_WEBHOOK_SECRET`: Svix secret for webhook E2E (must match app `RESEND_WEBHOOK_SECRET`)
- `E2E_RESEND_EMAIL_ID`: optional `resend_email_id` to target during webhook E2E

Commands:

```sh
pnpm run test:e2e:install
pnpm run test:e2e
pnpm run test:e2e:ci
```

Reference docs:

- [Resend: End-to-End testing with Playwright](https://resend.com/docs/knowledge-base/end-to-end-testing-with-playwright)
- [Resend: What email addresses to use for testing](https://resend.com/docs/knowledge-base/what-email-addresses-to-use-for-testing)
- [Project E2E Runbook](docs/e2e.md)

## Load Calibration

Run the send-batch load harness:

```sh
pnpm run test:load
pnpm run test:load:db
```

Optional env overrides:

- `LOAD_TOTAL_SENDS` (default `50000`)
- `LOAD_WORKERS` (default `10`)
- `LOAD_CLAIM_LIMIT` (default `100`, max `100`)
- `LOAD_FAILURE_RATE` (default `0`, range `0..1`)

DB-backed profile overrides:

- `LOAD_DB_CONFIRM=yes` (required safety gate)
- `LOAD_DB_TOTAL_SENDS` (default `50000`)
- `LOAD_DB_WORKERS` (default `10`)
- `LOAD_DB_CLAIM_LIMIT` (default `100`, max `500`)

Detailed calibration report:

- [Send-Batch Load Calibration](docs/load-calibration.md)
- [Staging Readiness Checklist](docs/staging-readiness.md)
- [Staging Readiness Report (2026-02-07)](docs/staging-readiness-report-2026-02-07.md)
- [Staging Pass Gates](docs/staging-pass-gates.md)
- [Operational Runbooks](docs/operational-runbooks.md)

### Staging Gate Runner

Run all automated staging gates (unit tests, 3x E2E, load profile) sequentially:

```sh
./scripts/staging-gates.sh
```

See [Staging Pass Gates](docs/staging-pass-gates.md) for pass criteria and failure protocol.

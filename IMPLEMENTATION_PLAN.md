# HogCaster Implementation Plan (Revised for 1M+ Scale)

Tightly scoped todos ordered for fastest safe MVP, with production safeguards on the critical path.

Design constraints applied:
- Must support broadcasts to 1M+ recipients
- Must support fallback secret storage strategy
- Must enforce compliance gates before send

## Current Status (February 7, 2026)

Completed:
- Phase 1 (foundation, migrations, auth/security baseline)
- Phase 2 (secrets/providers + connections + module wiring)
- Phase 3 (subscriptions + cohorts endpoints)
- Phase 4 (renderer, broadcast CRUD/stats, compliance preflight with send gating)
- Phase 5 foundation (Inngest endpoint, streaming orchestrator, claim-based batch worker)
- Most of Phase 6 and Phase 7 scaffolding (webhooks, unsubscribe, retention purge, HTMX pages)

Recently completed:
- Deep retry/backoff and non-retriable error classification hardening in send worker:
  - `NonRetriableError` for broadcast-not-found, idempotency key errors
  - `RetryAfterError` for 429 rate limits (respects Resend `retry-after` header, 60s fallback)
  - Explicit `retries: 3` config (3 retries = 4 total attempts)
  - `onFailure` dead-letter handler marks stuck `processing` rows as `failed`
  - Batch RPC `update_sent_broadcast_sends` replaces 100 sequential DB calls
  - New migration: `20260207000001_update_sent_broadcast_sends.sql`
- Send pipeline integration test suite (`__tests__/integration/send-pipeline.test.ts`) — 10 tests:
  - Happy path: end-to-end, subscription filtering, finalization timing, dedup, empty cohort
  - Error paths: 429 rate-limit revert-to-pending, idempotency `NonRetriableError` marks failed,
    `onFailure` handler marks processing→failed and finalizes, invalid-email skipping,
    mixed success (partial batch failure with pending revert)

Recently completed (hardening):
- Silent catch blocks replaced with `console.warn` logging across posthog-client, resend-client, subscription-manager, and rate-limit fallback
- `APP_URL` environment variable is now required in send-batch (no silent localhost fallback — prevents broken unsubscribe links)
- Secret provider unit tests added (`encrypted-db-provider.test.ts`, `vault-provider.test.ts`)

Previously documented:
- Operational runbooks (`docs/operational-runbooks.md`): secret outage/fallback, rotation, stuck broadcast recovery, webhook abuse
- Staging pass gate definitions (`docs/staging-pass-gates.md`): automated gate runner, go/no-go matrix, failure protocol

Recently completed (production readiness):
- `bun run typecheck` script added to package.json (`bunx tsc --noEmit`)
- GitHub Actions CI/CD pipeline (`.github/workflows/ci.yml`): quality (lint + typecheck) → test with dummy env vars
- Environment validation script (`scripts/validate-env.sh`): checks 8 required env vars
- Post-deployment smoke tests (`scripts/smoke-test.sh`): 4 HTTP checks (health 200, auth 401, webhook 401, static 200)
- Hardened `vercel.json`: `@vercel/bun` runtime, `maxDuration: 30`, rewrites (not legacy routes), inngest function config, edge security headers
- Middleware unit tests: auth (4 tests), security-headers (2), CORS (3), CSRF (6) — 15 new tests
- Total test suite: 125 tests across 34 files, all passing

Recently completed (CI/CD unblock):
- Fixed all 28 pre-existing typecheck errors and 20 lint errors:
  - Non-null assertions (`!.`) replaced with optional chaining (`?.`) in `send-pipeline.test.ts`
  - Fetch mock casts fixed with `as unknown as typeof fetch` intermediate cast (send-batch, checker, rate-limit tests)
  - `BroadcastRow`/`BroadcastSendRow` to `Record<string, unknown>` casts fixed with `as unknown` intermediate
  - Implicit `any` on `params` callbacks typed explicitly
  - Missing `preflight` handler added to `happy-path.test.ts` mock
  - `purge-expired-data.ts`: fixed `.select()` arg count after `.delete()`, separated `cron` into trigger arg for `createFunction`
  - `encrypted-db-provider.ts`: `Uint8Array` cast for `crypto.subtle.importKey` compatibility
  - `send-batch.ts`: throttle period string cast to Inngest literal type
- CI/CD pipeline now passes end-to-end: typecheck (0 errors), lint (0 errors), tests (125/125)

Remaining for production readiness:
- Staging e2e integration runs against pass gates
- 1M+ load/soak tests and contention profiling in staging
- Operational drill execution (tabletop walkthroughs of runbooks)

---

## Phase 1: Foundation + Baseline Security

### 1.1 — Project Scaffolding
- `bun init` with TypeScript
- Configure `tsconfig.json` (strict, path alias `@/` -> `src/`)
- Add dependencies: `@supabase/supabase-js`, `inngest`, `resend`, `marked`, `zod`, `svix`
- Add dev dependencies: `vitest`, `msw`, `@types/bun`, `@biomejs/biome`
- Create `vitest.config.ts` with path aliases, globals, MSW setup
- Create MSW setup files:
  - `__tests__/mocks/handlers.ts` - PostHog + Resend mock HTTP handlers
  - `__tests__/mocks/server.ts` - MSW server setup (`setupServer`)
- Create directory structure per `specs/repo-structure.md`:
  ```
  api/
  src/
    lib/
    modules/
    routes/
    pages/
    inngest/
  supabase/
    migrations/
  __tests__/
  ```
- Create `src/lib/result.ts` - `Result<T, E>` + helpers + `ModuleError`
- Create `src/lib/config.ts` - typed env var access with Zod validation
- **Test:** `result.test.ts`

### 1.2 — Database Schema & Migrations (Split, Not Monolithic)
- Create migration series (not single file):
  - `*_core_tables.sql` - `admin_config`, `subscriptions`, `broadcasts`, `broadcast_sends`, `webhook_events`, `soft_bounces`, `broadcast_runs`
  - `*_constraints_indexes.sql` - unique/index/check constraints
  - `*_functions_triggers.sql` - stats increments, `updated_at`, queue claims
  - `*_rls_policies.sql` - admin-only policies
  - `*_secrets.sql` - secret metadata tables and vault RPC wrappers
  - `*_update_sent_broadcast_sends.sql` - bulk-update RPC for send-batch worker
- Include scale-safe schema updates:
  - `broadcast_runs` table for resumable broadcast execution checkpoints
  - unique constraint on `(broadcast_id, recipient_email)`
  - deterministic idempotency key columns
  - indexes for queue claim paths and webhook lookup paths
- Document runbooks: `supabase db reset`, `supabase db push`, migration rollback strategy
- **Test:** `schema-smoke.test.ts` (migration apply + core invariants)

### 1.3 — Server Entry Point, Health, and Middleware Skeleton
- Create `src/index.ts` - Bun.serve with pattern-matching router
- Create `api/index.ts` - Vercel serverless adapter
- Create `api/inngest.ts` - Inngest serve endpoint placeholder
- Create `vercel.json` - Inngest rewrite before catch-all
- Implement `GET /api/health` -> `{ status: "healthy", version, timestamp }`
- Create middleware:
  - `src/routes/middleware/cors.ts`
  - `src/routes/middleware/security-headers.ts`
  - `src/routes/middleware/error-handler.ts`
  - `src/routes/middleware/validation.ts`
- Middleware pipeline: CORS -> security headers -> validation -> route dispatch -> error handling
- **Test:** `health.test.ts`

### 1.4 — Auth: Signup, Login, Logout, Reset Password
- Create `src/lib/db.ts` - Supabase server client (service role)
- Create `src/lib/auth-client.ts` - Supabase auth client (anon key JWT validation)
- Create `src/lib/cookies.ts` - `parseCookies()`, `extractSessionToken()`
- Create `src/routes/middleware/auth.ts` - bearer + session cookie auth
- Create `src/routes/handlers/auth.ts`:
  - `POST /api/auth/signup` - first-admin bootstrap with DB-enforced atomic claim
  - `POST /api/auth/login`
  - `POST /api/auth/logout`
  - `POST /api/auth/reset-password` (always 200)
- **Test:** `auth.test.ts` includes concurrent signup race scenario

### 1.5 — CSRF + Durable Rate Limiting (Moved Early)
- Create `src/routes/middleware/csrf.ts` - double-submit cookie for mutation routes
- Create `src/routes/middleware/rate-limit.ts` - shared-store limiter (Redis/Upstash or Supabase-backed token bucket)
- Enforce route-specific policies:
  - auth endpoints
  - send trigger endpoint
  - webhook endpoint
- **Test:** `middleware-security.test.ts`

---

## Phase 2: Secrets + Connection Management

### 2.1 — Secret Provider Abstraction + Fallback Strategy
- Create `src/modules/secrets/`:
  - `SecretProvider` interface
  - `SupabaseVaultProvider` (primary)
  - `EncryptedDbProvider` (fallback, AES-GCM envelope encryption)
  - provider health checks + metadata persistence
- Store provider metadata for each secret (supports rotation/migration)
- Add secret rotation and migration utility command
- **Test:** `secrets-provider.test.ts`, `encrypted-db-provider.test.ts`, `vault-provider.test.ts`

### 2.2 — PostHog Connection CRUD
- Create `src/modules/posthog-client/`:
  - `validateConnection({ instanceUrl, apiKey, projectApiKey, projectId })`
  - `listCohorts()`, `getCohort()`, `getCohortMembers()` (paginated), `getAllCohortMembers()` (AsyncGenerator)
  - all return `Result<T, ModuleError>`
- Create `src/routes/handlers/connections.ts` (PostHog):
  - `POST /api/connections/posthog` - validate + store secrets via `SecretProvider`
  - `DELETE /api/connections/posthog`
- **Test:** `posthog-client.test.ts`

### 2.3 — Resend Connection CRUD + Unified Status Endpoint
- Create `src/modules/resend-client/`:
  - `validateConnection({ apiKey })`
  - `send()`, `sendBatch()` (max 100), `listDomains()`
  - idempotency-key support + rate-limit aware error mapping
- Create `src/routes/handlers/connections.ts` (Resend):
  - `POST /api/connections/resend` - validate + store via `SecretProvider`
  - `DELETE /api/connections/resend`
- Add `GET /api/connections` unified status endpoint (no key exposure)
- **Test:** `resend-client.test.ts`

### 2.4 — Module Wiring (Composition Root)
- Create `src/lib/modules.ts` composition root:
  - Supabase
  - Secret provider selection + fallback logic
  - PostHog + Resend clients (lazy, from DB config)
  - managers and handlers wiring
- Export `getModules()` singleton
- **Test:** integration coverage via route tests

---

## Phase 3: Audiences & Subscriptions

### 3.1 — Subscription Manager + API Routes
- Create `src/modules/subscription-manager/`:
  - `ensureSubscription(email)`
  - `filterSubscribed(emails)`
  - `unsubscribe(email)` / `resubscribe(email)`
  - `isSubscribed(email)` with precedence: complained > bounced > soft_bounced > unsubscribed > subscribed
  - `getSubscriptionStatuses(emails)`
  - `processDeliveryEvent(email, eventType)`
  - `listSubscriptions(filters, pagination)`
  - `getStats()`
  - soft bounce policy: 3 in 7 days -> `bounced`
- Create `src/routes/handlers/subscriptions.ts`
- **Test:** `subscription-manager.test.ts`

### 3.2 — Cohort Endpoints
- Create `src/routes/handlers/cohorts.ts`:
  - `GET /api/cohorts`
  - `GET /api/cohorts/:id/count` (deliverable estimate)
- **Test:** `cohorts.test.ts`

---

## Phase 4: Compose, Validation, and Compliance Gates

### 4.1 — Email Renderer
- Create `src/modules/email-renderer/`:
  - markdown to HTML (sanitized)
  - variable substitution + escaping rules
  - full render pipeline
  - unsubscribe footer support
  - variable extraction + validation
- **Test:** `email-renderer.test.ts`

### 4.2 — Broadcast Manager (CRUD + State Machine)
- Create `src/modules/broadcast-manager/`:
  - CRUD for drafts
  - recipient estimation
  - progress calculation
  - strict state transition validation
- Create `src/routes/handlers/broadcasts.ts`:
  - CRUD + preview + stats
- **Test:** `broadcast-manager.test.ts`

### 4.3 — Compliance Preflight Gates (Hard Block Before Send)
- Create `src/modules/compliance-preflight/`:
  - domain verification check (Resend)
  - required headers check (`List-Unsubscribe`, `List-Unsubscribe-Post`)
  - unsubscribe URL/template validation
  - required sender/footer metadata check
  - suppression enforcement check
- Add `POST /api/broadcasts/:id/preflight`
- Gate `POST /api/broadcasts/:id/send` on passing preflight; failures return `422` with actionable reasons
- **Test:** `compliance-preflight.test.ts`

---

## Phase 5: Send Pipeline (1M+ Ready)

### 5.1a — Inngest Client Setup & Serve Endpoint
- Create `src/inngest/client.ts` with typed events
- Create `src/inngest/index.ts` with function exports + serve handler
- Update `api/inngest.ts` for `POST` and `PUT`
- Mount `/api/inngest` in local Bun router
- Verify registration with local script `bun run dev:inngest`
- **Test:** endpoint responds to `PUT` and `POST`

### 5.1b — Send Broadcast Orchestrator (Streaming + Checkpointed)
- Create `src/inngest/functions/send-broadcast.ts`:
  - validate broadcast state (`sending`)
  - open/resume `broadcast_runs` checkpoint
  - stream cohort members page-by-page (no full materialization)
  - filter through subscription manager incrementally
  - insert `broadcast_sends` in chunks (e.g., 5k)
  - enqueue `broadcast/send-batch` jobs progressively
  - checkpoint cursor + counters after each chunk
  - mark run complete when pagination exhausted
  - idempotency by `broadcastId` + run identifier
  - concurrency 1 per broadcast
  - onFailure marks broadcast/run `failed`
- Add send route behavior:
  - validate draft state
  - run compliance preflight
  - transition to `sending`
  - emit `broadcast/send`
  - return `202`
- **Test:** `send-broadcast.test.ts` includes resume-after-failure and large-page fanout

### 5.2 — Send Batch Worker (Claim-Based Parallelism)
- Create `src/inngest/functions/send-batch.ts`:
  - claim pending sends via DB (`FOR UPDATE SKIP LOCKED`)
  - render emails for claimed recipients
  - call Resend `sendBatch()` (max 100)
  - bulk-update send rows via `update_sent_broadcast_sends` RPC (single call, not sequential)
  - increment progress counters atomically
  - capture PostHog events for successful sends
  - mark broadcast `sent` when terminal conditions met
  - `retries: 3` (4 total attempts) with Inngest error types:
    - `RetryAfterError` for 429 rate limits (respects `retry-after` header)
    - `NonRetriableError` for idempotency errors and missing broadcast
    - Regular `Error` for transient failures (network, concurrent idempotent request, 5xx)
  - `onFailure` dead-letter handler: marks stuck `processing` sends as `failed`, finalizes broadcast
- **Test:** `send-batch.test.ts` includes multi-worker contention, idempotent reprocessing, error type assertions, and `handleSendBatchFailure` unit tests
- **Test:** `send-pipeline.test.ts` integration tests validate full orchestrator→worker flow including error classification, send status rollback, and finalization under failure

---

## Phase 6: Tracking, Webhooks, and Retention

### 6.1 — Webhook Processor
- Create `src/modules/webhook-processor/`:
  - Svix signature verification
  - replay window check via timestamp tolerance
  - dedupe by `event_id`
  - map/update send status
  - apply subscription side effects
  - forward analytics event asynchronously
- Create `POST /api/webhooks/resend` (no auth, signature-verified)
- **Test:** `webhook-processor.test.ts` includes replay rejection and out-of-order events

### 6.2 — Event Forwarder
- Create `src/modules/event-forwarder/` for PostHog transformation/mapping
- **Test:** `event-forwarder.test.ts`

### 6.3 — Unsubscribe Handler
- Create `src/modules/unsubscribe-handler/`
- Public routes:
  - `GET /unsubscribe/:sendId`
  - `POST /unsubscribe/:sendId`
  - RFC 8058 one-click handling
- **Test:** `unsubscribe-handler.test.ts`

### 6.4 — Purge Expired Data (Scheduled Job)
- Create `src/inngest/functions/purge-expired-data.ts`:
  - purge `broadcast_sends` > 90 days
  - purge `webhook_events` > 30 days
  - purge `soft_bounces` > 30 days
  - log purge counts
- Register in Inngest index
- **Test:** `purge-expired-data.test.ts`

---

## Phase 7: UI (HTMX)

### 7.1 — Layout, Auth Pages, Setup Wizard
- Create `src/pages/layout.ts` + shared partials
- Auth pages: `/login`, `/signup`
- Setup wizard `/setup`:
  - connect PostHog
  - connect Resend
  - redirect to `/broadcasts`
- Full-page vs HTMX partial negotiation via `HX-Request`
- **Test:** manual + smoke browser checks

### 7.2 — Settings Pages
- Create `/settings` page with connection forms
- HTMX swaps for create/update/delete status
- **Test:** API-covered + smoke browser checks

### 7.3 — Broadcast Pages
- Create `/broadcasts`, `/broadcasts/new`, `/broadcasts/:id`, `/broadcasts/:id/edit`
- HTMX preview, cohort count, send confirmation, preflight errors
- **Test:** API-covered + smoke browser checks

### 7.4 — Subscription Pages
- Create `/subscriptions` with filtering + inline updates
- **Test:** API-covered + smoke browser checks

---

## Phase 8: Integration, Scale, and Readiness

### 8.1 — Full Integration Test Suite
- End-to-end flow:
  - signup -> connect PostHog -> connect Resend -> preflight -> send -> webhook -> stats verification
- Uses Supabase test instance + mocked external APIs + Inngest test client
- **Test:** `integration.test.ts`
- **Done (send pipeline):** `__tests__/integration/send-pipeline.test.ts` — 10 tests covering
  orchestrator→worker happy paths (end-to-end, subscription filtering, finalization timing, dedup,
  empty cohort) and error/edge cases (429 rate-limit revert, idempotency NonRetriableError,
  onFailure dead-letter handler, invalid-email skipping, mixed partial-batch failure)

### 8.2 — Load and Soak Validation (1M+)
- Add load harness for send orchestration and worker throughput
- Validate:
  - no full-memory recipient materialization
  - queue claim/query performance
  - retry behavior under injected faults
  - acceptable DB contention and latency
- **Test:** `load-send.test.ts` (or scripted load profile)

### 8.3 — Operational Runbooks ✓
- **Done:** `docs/operational-runbooks.md` with 4 runbooks:
  - secret backend outage and fallback activation
  - secret rotation procedure
  - stuck broadcast recovery and run resume
  - webhook replay/abuse response
- **Done:** `docs/staging-pass-gates.md` with automated gate runner (`scripts/staging-gates.sh`)
- **Remaining:** tabletop drill execution

---

## Dependency Graph

```
1.1 Scaffolding
 └→ 1.2 Schema (split migrations + scale constraints)
     └→ 1.3 Server + middleware skeleton
         └→ 1.4 Auth
             └→ 1.5 CSRF + durable rate limiting
                 └→ 2.1 Secret provider + fallback
                     ├→ 2.2 PostHog connection
                     ├→ 2.3 Resend connection
                     └→ 2.4 Module wiring
                         ├→ 3.1 Subscription manager
                         │   └→ 3.2 Cohorts endpoints
                         ├→ 4.1 Email renderer
                         │   └→ 4.2 Broadcast manager
                         │       └→ 4.3 Compliance preflight gates
                         │           └→ 5.1a Inngest setup
                         │               └→ 5.1b Streaming orchestrator
                         │                   └→ 5.2 Claim-based batch worker
                         │                       └→ 6.1 Webhook processor
                         │                           ├→ 6.2 Event forwarder
                         │                           ├→ 6.3 Unsubscribe
                         │                           └→ 6.4 Retention purge
                         └→ 7.1 UI base/setup
                             ├→ 7.2 Settings
                             ├→ 7.3 Broadcast pages
                             └→ 7.4 Subscription pages

8.1-8.3 follow feature completion before production go-live
```

## MVP Critical Path (Safe Send)

Shortest path to "can safely send in production":
**1.1 -> 1.2 -> 1.3 -> 1.4 -> 1.5 -> 2.1 -> 2.2 -> 2.3 -> 2.4 -> 3.1 -> 4.1 -> 4.2 -> 4.3 -> 5.1a -> 5.1b -> 5.2**

Post-send correctness and operations:
- Tracking/retention: 6.1-6.4
- UI: 7.1-7.4
- Production readiness validation: 8.1-8.3

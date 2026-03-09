# E2E Runbook

This runbook covers local end-to-end testing for HogCaster using:

- Local Supabase
- Local Node app
- Local Inngest dev server
- Playwright E2E specs (app flow, Resend API, webhook signature flow)

## 1) Prerequisites

- Node 22+ installed
- `pnpm` available (`corepack enable pnpm`)
- Supabase CLI installed
- Dependencies installed:

```sh
pnpm install
```

- Playwright browser installed:

```sh
pnpm run test:e2e:install
```

## 2) Local Environment

Create `.env.local` (or equivalent loaded by Varlock) with project and test vars.

Example:

```bash
# App
NODE_ENV=development
APP_URL=http://localhost:3000

# Supabase (from `supabase start` output)
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...

# Security / secrets
RESEND_WEBHOOK_SECRET=whsec_...
SECRET_PROVIDER=supabase_vault
# Optional when using encrypted_db provider:
# SECRET_ENCRYPTION_KEY=base64-32-byte-key

# Inngest
INNGEST_EVENT_KEY=test
INNGEST_SIGNING_KEY=test
INNGEST_SEND_BATCH_CONCURRENCY=10
INNGEST_SEND_BATCH_THROTTLE_LIMIT=5
INNGEST_SEND_BATCH_THROTTLE_PERIOD=1s

# Playwright app-flow E2E (required for e2e/app-send.e2e.spec.ts)
E2E_APP_EMAIL=admin@example.com
E2E_APP_PASSWORD=password123
E2E_BROADCAST_ID=<existing-broadcast-id>

# Playwright Resend E2E (required for e2e/resend.e2e.spec.ts)
RESEND_E2E_API_KEY=re_...
RESEND_E2E_FROM=Acme <onboarding@resend.dev>
RESEND_E2E_TO=delivered@resend.dev

# Playwright webhook E2E (required for e2e/webhook.e2e.spec.ts)
E2E_WEBHOOK_SECRET=whsec_...   # must match RESEND_WEBHOOK_SECRET
E2E_RESEND_EMAIL_ID=email_test_123
```

## 3) Start Local Services

Terminal 1:

```sh
supabase start
supabase db reset
```

Terminal 2:

```sh
pnpm run dev
```

Terminal 3:

```sh
pnpm run dev:inngest
```

## 4) Seed App State

Before app-flow E2E:

1. Create/login an admin account.
2. Create required connection records (PostHog/Resend) if your flow needs them.
3. Create a draft broadcast and capture its ID into `E2E_BROADCAST_ID`.

Notes:

- If preflight fails, app-flow E2E expects `422` with checks and exits successfully.
- If send was already started, app-flow E2E allows `409`.

## 5) Run E2E Tests

Run all Playwright E2E:

```sh
pnpm run test:e2e
```

Run CI-friendly mode (single worker + line reporter):

```sh
pnpm run test:e2e:ci
```

Run headed mode:

```sh
pnpm run test:e2e:headed
```

## 6) DB Load Profile (Optional)

To profile real DB queue-claim contention paths:

```sh
LOAD_DB_CONFIRM=yes \
LOAD_DB_TOTAL_SENDS=50000 \
LOAD_DB_WORKERS=10 \
LOAD_DB_CLAIM_LIMIT=100 \
pnpm run test:load:db
```

This script creates a temporary broadcast and seed rows, runs parallel
`claim_pending_broadcast_sends` workers, then deletes the temporary broadcast.

## 7) Expected Behavior

- Missing env vars: related E2E specs are skipped.
- `e2e/resend.e2e.spec.ts`: verifies live Resend API call with test-mode address.
- `e2e/webhook.e2e.spec.ts`: verifies Svix signature acceptance and duplicate-event detection.
- `e2e/app-send.e2e.spec.ts`: verifies authenticated app API flow for preflight/send.

## 8) Troubleshooting

- `401` on webhook E2E:
  - ensure `E2E_WEBHOOK_SECRET` equals app `RESEND_WEBHOOK_SECRET`.
- `401` on app-flow login:
  - verify `E2E_APP_EMAIL` / `E2E_APP_PASSWORD`.
- `404` on preflight/send:
  - verify `E2E_BROADCAST_ID` exists in local DB.
- Resend failures:
  - verify `RESEND_E2E_API_KEY` and sender/recipient test addresses.

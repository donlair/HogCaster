# Deployment Spec

## Overview

HogCaster is deployed as a standalone Bun server with Supabase for the database and Inngest Cloud for background jobs. This spec covers project configuration, environment variables, setup procedures, and CI/CD.

**Single-tenant:** One instance per deployment. No multi-org configuration needed.

## Runtime Configuration

### Bun Server

HogCaster runs as a standalone Bun HTTP server using `Bun.serve`:

```typescript
// src/index.ts
Bun.serve({
  port: process.env.PORT || 3000,
  fetch(req) {
    return router.handle(req);
  },
});
```

### Deployment Options

| Option | Description | Best For |
|--------|-------------|----------|
| VPS / Docker | Run `bun run src/index.ts` directly | Self-hosted, full control |
| Vercel | Use Vercel's Bun runtime | Managed hosting, auto-scaling |
| Railway / Fly.io | Container-based deployment | Simple managed hosting |

### Local vs Production Entry Points

| Environment | Command | Entry Point | Runtime |
|-------------|---------|-------------|---------|
| Local dev | `bun run src/index.ts` | `src/index.ts` | Bun.serve (standalone HTTP) |
| Production | Vercel deploys automatically | `api/index.ts` | Vercel Bun serverless runtime |

Both entry points share the same router from `src/routes/index.ts`. Only the HTTP server wrapper differs.

### Vercel Configuration

**`vercel.json`** (complete configuration):

```json
{
  "buildCommand": "bun install",
  "installCommand": "bun install",
  "framework": null,
  "regions": ["iad1"],
  "functions": {
    "api/index.ts": {
      "runtime": "@vercel/bun",
      "maxDuration": 30
    }
  },
  "rewrites": [
    {
      "source": "/(.*)",
      "destination": "/api/index.ts"
    }
  ],
  "headers": [
    {
      "source": "/api/(.*)",
      "headers": [
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "X-XSS-Protection", "value": "1; mode=block" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" }
      ]
    }
  ]
}
```

**Key configuration notes:**
- `runtime: "@vercel/bun"` — uses Vercel's Bun runtime instead of Node.js
- `rewrites` — all routes are caught by the single `api/index.ts` serverless function
- `maxDuration: 30` — 30s timeout for serverless functions (webhook processing, API routes)
- Inngest functions run on Inngest Cloud (not Vercel), so they have their own 300s timeout

### Timeouts

| Function Type | Timeout | Notes |
|--------------|---------|-------|
| API routes | 10s | Standard request timeout |
| Webhook receiver | 10s | Must respond quickly; queue processing via Inngest |
| Inngest functions | 300s | Background job timeout (configurable in Inngest) |
| Inngest step (hard limit) | 2h | Per-step execution ceiling; not configurable. Use AbortController for shorter app-level timeouts |

## Get Your API Keys

### Supabase

1. Go to [supabase.com](https://supabase.com) → Your Project → Settings → API
2. Copy **Project URL** → `SUPABASE_URL`
3. Copy **anon public** key → `SUPABASE_ANON_KEY`
4. Copy **service_role secret** key → `SUPABASE_SERVICE_ROLE_KEY`
5. Go to Settings → Database → Connection string → Copy URI → `DATABASE_URL`

### Inngest

1. Go to [inngest.com](https://inngest.com) → Your App → Settings
2. Copy **Event Key** → `INNGEST_EVENT_KEY`
3. Copy **Signing Key** → `INNGEST_SIGNING_KEY`

### Resend Webhook Secret

1. Go to [resend.com](https://resend.com) → Webhooks → Your Endpoint
2. Copy **Signing Secret** → `RESEND_WEBHOOK_SECRET`

> **Note:** PostHog and Resend API keys are entered through the HogCaster /setup UI, not as environment variables. They are stored encrypted in Supabase Vault.

## Environment Variables

### Required

| Variable | Description | Example |
|----------|------------|---------|
| `DATABASE_URL` | Supabase Postgres connection string | `postgres://user:pass@host:5432/db` |
| `SUPABASE_URL` | Supabase project URL | `https://abc123.supabase.co` |
| `SUPABASE_ANON_KEY` | Supabase anonymous (public) key | `eyJ...` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key (server-side only) | `eyJ...` |
| `INNGEST_EVENT_KEY` | Inngest event key | `...` |
| `INNGEST_SIGNING_KEY` | Inngest signing key | `signkey-...` |
| `APP_URL` | Public application URL (for CORS, unsubscribe links) | `https://hogcaster.app` |
| `RESEND_WEBHOOK_SECRET` | Resend webhook signing secret | `whsec_...` |
| `SUPABASE_WEBHOOK_KEY` | Supabase JWT for `hogcaster_webhook` role (webhook/unsubscribe endpoints) | `eyJ...` |

### Optional

| Variable | Description | Default |
|----------|------------|---------|
| `PORT` | HTTP server port | `3000` |
| `INNGEST_DEV_SERVER_URL` | Inngest dev server for local development | — |
| `LOG_LEVEL` | Logging level | `info` |
| `RATE_LIMIT_API` | API requests per minute | `100` |
| `RATE_LIMIT_SENDS` | Broadcast sends per hour | `5` |

### .env.example

```
# Database
DATABASE_URL=postgres://postgres:password@localhost:5432/hogcaster
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Inngest
INNGEST_EVENT_KEY=
INNGEST_SIGNING_KEY=

# Resend (stored in Supabase Vault, not env vars)
# RESEND_API_KEY is stored encrypted in the database via Supabase Vault.
# It is entered through the /setup UI and saved to the resend_connections table.
#
# RESEND_WEBHOOK_SECRET is intentionally an env var (not Vault).
# It's needed synchronously on every webhook for HMAC signature verification.
# Find it in: Resend Dashboard → Webhooks → your endpoint → Signing Secret
RESEND_WEBHOOK_SECRET=

# App
APP_URL=http://localhost:3000
PORT=3000
LOG_LEVEL=debug

# Webhook role (required — least-privilege role for webhook/unsubscribe endpoints)
# Generate with: SUPABASE_JWT_SECRET=<secret> bun run scripts/generate-webhook-jwt.ts
SUPABASE_WEBHOOK_KEY=
```

**Note:** PostHog API key and Resend API key are stored encrypted in the database via Supabase Vault. They are entered through the `/setup` UI flow, not environment variables. See [Encryption Spec](../data/encryption.md).

## Supabase Setup

### Project Creation

1. Create a new Supabase project
2. Note the project URL, anon key, and service role key
3. Enable the `uuid-ossp` extension (for `gen_random_uuid()`)
4. Enable the `pgsodium` extension (for Supabase Vault encryption)

### Supabase Vault Setup

After creating the project, enable Vault for API key encryption:

```sql
-- Vault is enabled by default on Supabase.
-- Store secrets via the vault.create_secret function:
SELECT vault.create_secret('your-posthog-api-key', 'PostHog API Key', 'posthog_api_key');
SELECT vault.create_secret('your-resend-api-key', 'Resend API Key', 'resend_api_key');
```

**Verification steps** — after creating the Supabase project, confirm that the required extensions and schema are in place:

```sql
-- Verify pgsodium extension is enabled (required for Vault encryption)
SELECT * FROM pg_extension WHERE extname = 'pgsodium';
-- Should return one row. If empty, enable it: CREATE EXTENSION IF NOT EXISTS pgsodium;

-- Verify the Vault schema exists
SELECT count(*) FROM information_schema.schemata WHERE schema_name = 'vault';
-- Should return 1. The vault schema is created automatically when pgsodium is enabled.
```

> **Note:** The Vault RPC functions (`hogcaster_vault_create_secret`, `hogcaster_vault_read_secret`, `hogcaster_vault_update_secret`) are **not** created manually. They are created by the database migrations when you run `supabase db push`. Do not attempt to create them by hand.

See [Encryption Spec](../data/encryption.md) for details on reading decrypted secrets. See [Encryption Spec](../data/encryption.md) for Vault RPC function definitions and usage patterns.

### Webhook Role Setup

The `hogcaster_webhook` Postgres role is created automatically by the consolidated migration `20260210000001_initial_schema.sql`. It provides least-privilege access for webhook and unsubscribe endpoints.

To use it:

1. Run `supabase db push` to apply the migration (creates the role and grants)
2. Generate a JWT: `SUPABASE_JWT_SECRET=<your-jwt-secret> bun run scripts/generate-webhook-jwt.ts`
3. Set the generated token as `SUPABASE_WEBHOOK_KEY` in your environment

### Database Migrations

Migrations are managed with Supabase CLI:

```bash
# Initialize (first time)
supabase init

# Create a new migration
supabase migration new create_broadcasts_table

# Apply migrations locally
supabase db reset

# Push to remote
supabase db push
```

Migration files live in `supabase/migrations/` and are applied in order.

### RLS Policies

Apply RLS policies after all tables are created. See [Data Schema](../data/schema.md) for policy definitions.

## Inngest Cloud Setup

1. Create an Inngest Cloud account
2. Create an app named `hogcaster`
3. Note the event key and signing key
4. Register the function serve endpoint: `POST /api/inngest`

### Inngest Serve Handler

```typescript
// src/inngest/index.ts
import { serve } from 'inngest/bun'; // Bun adapter
import { inngest } from '@/inngest/client';
import { sendBroadcast, sendBatch } from '@/inngest/functions';

export const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch],
});
```

### Local Development

Run Inngest Dev Server alongside the app:

```bash
npx inngest-cli@latest dev
```

The dev server provides:
- Local function execution
- Event replay
- Dashboard at `http://localhost:8288`

## Resend Webhook Setup

1. Go to Resend Dashboard → Webhooks
2. Create a new webhook endpoint: `https://your-app-url.com/api/webhooks/resend`
3. Select events: `email.sent`, `email.delivered`, `email.opened`, `email.clicked`, `email.bounced`, `email.complained`, `email.delivery_delayed`, `email.failed`
4. Note the webhook signing secret and set as `RESEND_WEBHOOK_SECRET`

### Avoiding Redirects on Webhook Endpoint

**Critical requirement:** The webhook endpoint must return a 2xx status code directly. Svix (Resend's webhook delivery system) treats 3xx redirects as delivery failures and will retry indefinitely.

**Vercel Configuration:**

Vercel's default behavior is safe — the `rewrites` configuration in `vercel.json` internally routes requests without issuing HTTP redirects. However, verify that:

- No custom middleware issues redirects for `/api/webhooks/resend`
- The exact URL registered in Resend matches the deployed endpoint (including trailing slash presence/absence)
- No domain-level redirects (e.g., apex → www, HTTP → HTTPS) apply to the webhook path

**Load Balancer / Reverse Proxy Configuration:**

If deploying behind a load balancer or reverse proxy (Nginx, Cloudflare, etc.):

- **Disable trailing slash normalization** on `/api/webhooks/resend`
- **Pass through the response** without modification — do not issue 301/302 redirects
- **Ensure SSL termination** happens at the load balancer so the application receives the request and can respond directly

Example Nginx configuration:

```nginx
location = /api/webhooks/resend {
    # Disable automatic trailing slash redirect
    proxy_pass http://backend:3000;
    proxy_redirect off;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

**Verification:**

After configuring the webhook, test that it returns 2xx directly:

```bash
# Should return 401 (invalid signature), not 301/302
curl -i -X POST https://your-app-url.com/api/webhooks/resend
# Expected first line: HTTP/1.1 401 Unauthorized (or HTTP/2 401)
# NOT: HTTP/1.1 301 Moved Permanently
```

If you see a 3xx response, check for:
- Redirecting middleware in your application code
- Load balancer/proxy redirect rules
- Domain-level redirects (ensure the webhook URL uses the canonical domain)

### Webhook IP Allowlisting (Optional)

For additional security, you can configure your infrastructure to only accept webhook requests from Resend's known source IP addresses.

**Resend webhook source IPs:**
- IPv4: `44.228.126.217`, `50.112.21.217`, `52.24.126.164`, `54.148.139.208`
- IPv6: `2600:1f24:64:8000::/52`

#### Vercel Configuration

Vercel does not support IP allowlisting at the function level. If you need IP-based filtering:
- Use a proxy/CDN in front of Vercel (e.g., Cloudflare, Fastly)
- Configure the proxy to allowlist Resend IPs for `/api/webhooks/resend`

#### Nginx Configuration

```nginx
# /etc/nginx/conf.d/resend-webhook-allowlist.conf
geo $resend_webhook_allowed {
    default 0;
    44.228.126.217 1;
    50.112.21.217 1;
    52.24.126.164 1;
    54.148.139.208 1;
    2600:1f24:64:8000::/52 1;
}

server {
    location = /api/webhooks/resend {
        if ($resend_webhook_allowed = 0) {
            return 403;
        }
        proxy_pass http://backend:3000;
        # ... other proxy settings
    }
}
```

#### Cloudflare Configuration

Use Cloudflare Firewall Rules to allowlist IPs:
1. Go to Security → WAF → Firewall Rules
2. Create rule: `(http.request.uri.path eq "/api/webhooks/resend") and (not ip.src in {44.228.126.217 50.112.21.217 52.24.126.164 54.148.139.208 2600:1f24:64:8000::/52})`
3. Action: Block

**Important:** IP allowlisting is a supplementary measure. Always verify webhook signatures (HMAC-SHA256) as the primary security mechanism. See [Security Spec](../auth/security.md#webhook-security) for signature verification details.

## Local Development Setup

### Prerequisites

- Bun >= 1.0
- Docker (for local Supabase)
- Supabase CLI

### Steps

```bash
# 1. Clone repository
git clone <repo-url>
cd hogcaster

# 2. Install dependencies
bun install

# 3. Start local Supabase
supabase start

# 4. Apply migrations
supabase db reset

# 5. Copy environment template
cp .env.example .env.local
# Edit .env.local with local Supabase credentials

# 6. Start Inngest dev server (in separate terminal)
npx inngest-cli@latest dev

# 7. Start app
bun run dev
```

### Seed Data

```bash
bun run scripts/seed-db.ts
```

Seeds a test admin user and sample broadcasts for development.

## CI/CD Pipeline

### GitHub Actions (Recommended)

```yaml
# .github/workflows/ci.yml
name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: bun run lint
      - run: bun run typecheck
      - run: bun run test

  deploy:
    needs: test
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: amondnet/vercel-action@v25
        with:
          vercel-token: ${{ secrets.VERCEL_TOKEN }}
          vercel-org-id: ${{ secrets.VERCEL_ORG_ID }}
          vercel-project-id: ${{ secrets.VERCEL_PROJECT_ID }}
          vercel-args: '--prod'
```

### Pre-Deploy Checklist

- [ ] All tests pass (`bun run test`)
- [ ] TypeScript compiles without errors (`bun run typecheck`)
- [ ] Lint passes (`bun run lint`)
- [ ] Database migrations are pushed to Supabase (`supabase db push`)
- [ ] Environment variables are set in deployment platform
- [ ] Vault RPC functions are created (see [Encryption Spec](../data/encryption.md))

### Environment Validation Script

Run this script to verify all required environment variables are set:

```bash
#!/bin/bash
# scripts/validate-env.sh

REQUIRED_VARS=(
  "DATABASE_URL"
  "SUPABASE_URL"
  "SUPABASE_ANON_KEY"
  "SUPABASE_SERVICE_ROLE_KEY"
  "INNGEST_EVENT_KEY"
  "INNGEST_SIGNING_KEY"
  "APP_URL"
  "RESEND_WEBHOOK_SECRET"
)

missing=0
for var in "${REQUIRED_VARS[@]}"; do
  if [ -z "${!var}" ]; then
    echo "ERROR: $var is not set"
    missing=$((missing + 1))
  else
    echo "OK: $var is set"
  fi
done

if [ $missing -gt 0 ]; then
  echo ""
  echo "$missing required variable(s) missing"
  exit 1
fi

echo ""
echo "All required variables are set"
```

### Migration Verification

After pushing migrations, verify they were applied:

```bash
# Check migration status
supabase migration list

# Verify tables exist (all should have hogcaster_ prefix)
supabase db exec "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'hogcaster_%' ORDER BY tablename;"

# Verify Vault is working
supabase db exec "SELECT count(*) FROM vault.secrets;"
```

## First Deployment Checklist

Step-by-step guide for deploying HogCaster for the first time:

### 1. Create Vercel Project

```bash
# Install Vercel CLI
bun add -g vercel

# Link repository to Vercel
vercel link
```

### 2. Set Environment Variables

Set all required env vars in the Vercel dashboard (Settings → Environment Variables):

- `DATABASE_URL`
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `INNGEST_EVENT_KEY`
- `INNGEST_SIGNING_KEY`
- `APP_URL` (your production URL, e.g. `https://hogcaster.app`)
- `RESEND_WEBHOOK_SECRET`
- `SUPABASE_WEBHOOK_KEY` (generate with `scripts/generate-webhook-jwt.ts`)

### 3. Push Database Migrations

```bash
supabase db push
```

### 4. Deploy

```bash
vercel --prod
```

### 5. Verify Deployment

```bash
# Check health endpoint
curl https://your-app-url.com/api/health
# Expected: {"status":"healthy","checks":{"database":"ok","posthog":"ok","resend":"ok"}}
```

### 6. Post-Deployment Setup

1. **Register Inngest endpoint**: In Inngest Cloud, add your serve URL: `https://your-app-url.com/api/inngest`
2. **Configure Resend webhook**: In Resend Dashboard → Webhooks, set endpoint to `https://your-app-url.com/api/webhooks/resend`
3. **Sign up as admin**: Visit `https://your-app-url.com/signup` to create the admin account
4. **Configure connections**: Complete the setup wizard (PostHog + Resend API keys)

## Environment Strategy

### Production vs Preview vs Development

HogCaster uses three deployment environments with separate infrastructure:

| Environment | Supabase | Inngest | Resend | APP_URL |
|-------------|----------|---------|--------|---------|
| **Production** | Production Supabase project | Inngest Cloud (production) | Production Resend account | `https://hogcaster.app` |
| **Preview** (PR deploys) | Separate Supabase project or branch DB | Inngest Cloud (branch env) | Resend sandbox/test mode | `https://<branch>.hogcaster.vercel.app` |
| **Local development** | `supabase start` (local Docker) | `inngest-cli dev` (local) | Not connected (MSW mocks) | `http://localhost:3000` |

### Vercel Environment Variable Scoping

Vercel supports scoping environment variables to specific environments:

| Variable | Production | Preview | Development |
|----------|-----------|---------|-------------|
| `DATABASE_URL` | Production Supabase | Preview Supabase project | Local Supabase |
| `SUPABASE_URL` | Production project URL | Preview project URL | `http://localhost:54321` |
| `SUPABASE_ANON_KEY` | Production anon key | Preview anon key | Local anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Production service role | Preview service role | Local service role |
| `APP_URL` | `https://hogcaster.app` | `https://<branch>.vercel.app` | `http://localhost:3000` |
| `RESEND_WEBHOOK_SECRET` | Production webhook secret | Test webhook secret | Test secret |
| `INNGEST_EVENT_KEY` | Production event key | Branch event key | Dev server key |
| `INNGEST_SIGNING_KEY` | Production signing key | Branch signing key | Dev server key |
| `SUPABASE_WEBHOOK_KEY` | Production webhook JWT | Preview webhook JWT | Local webhook JWT |

**Important:** Preview deployments must use a **separate Supabase project** (not the production database) to prevent test data from polluting production. Create a dedicated "hogcaster-preview" Supabase project for this purpose.

### Inngest Cloud Verification

After deployment, verify Inngest functions are correctly registered:

1. **Open Inngest Cloud Dashboard** → Your App → Functions tab
2. **Verify functions are listed:** `send-broadcast`, `send-batch` should appear
3. **Check serve URL:** Settings → Serve URL should show `https://your-app.com/api/inngest`
4. **Test function registration:** In Inngest Dashboard, click "Test Function" on `send-broadcast`
5. **Check webhook URL:** Ensure Inngest can reach your deployment (no 404/500 on PUT /api/inngest)

If functions don't appear:
- Verify the deployment is accessible at the serve URL
- Check that `PUT /api/inngest` returns 200 (Inngest uses PUT for function registration/sync)
- Check Vercel function logs for startup errors

### DNS/Domain Setup for Unsubscribe Links

Unsubscribe links in emails use `APP_URL`:
```
List-Unsubscribe: <https://hogcaster.app/unsubscribe/{send_id}>
```

| Environment | Unsubscribe Domain | Requirement |
|-------------|-------------------|-------------|
| **Production** | `hogcaster.app` (or your custom domain) | DNS configured and SSL active |
| **Preview** | `<branch>.hogcaster.vercel.app` | Automatic via Vercel |
| **Local** | `http://localhost:3000` | Only works for local testing |

**Production DNS setup:**
1. Add your custom domain in Vercel (Project Settings → Domains)
2. Configure DNS records as instructed by Vercel (CNAME or A record)
3. Set `APP_URL=https://yourdomain.com` in production environment variables
4. SSL is automatic via Vercel

**Preview caveat:** Unsubscribe links in emails sent from preview deployments will point to the preview URL. These URLs become invalid when the preview deployment is removed. This is acceptable for testing.

## Troubleshooting

### Common Deployment Failures

| Issue | Symptom | Resolution |
|-------|---------|------------|
| Missing env vars | App crashes on startup | Run `scripts/validate-env.sh`; set missing vars in Vercel dashboard |
| Database connection refused | `ECONNREFUSED` on health check | Verify `DATABASE_URL` is correct; check Supabase project is running |
| Inngest functions not registered | Functions don't execute | Verify Inngest serve endpoint is reachable at `POST /api/inngest`; check Inngest dashboard |
| Webhook signature failures | All webhooks return 401 | Verify `RESEND_WEBHOOK_SECRET` matches the secret in Resend dashboard |
| Vault decryption fails | "Secret not found" errors | Verify pgsodium extension is enabled; re-save connections via /settings |
| Bun runtime errors on Vercel | Build succeeds but runtime fails | Check Vercel function logs; ensure `@vercel/bun` runtime is specified in vercel.json |
| CORS errors in browser | Preflight requests fail | Verify `APP_URL` env var matches the actual deployment URL |
| Cold start timeouts | First request after idle times out | Increase `maxDuration` in vercel.json if needed (max 30s on Pro plan) |

## Capacity Planning

### Supabase Plan Limits

| Resource | Free Tier | Pro Tier | Relevance to HogCaster |
|----------|-----------|----------|------------------------|
| Database size | 500 MB | 8 GB | `broadcast_sends` grows ~1KB/row |
| API requests | 500K/month | Unlimited | Each page load = 1-3 API calls |
| Edge function invocations | 500K/month | 2M/month | N/A (HogCaster uses Bun.serve, not edge functions) |
| Vault secrets | Unlimited | Unlimited | Only 2-4 secrets needed |

### Storage Growth Estimates

- A single 10,000-recipient broadcast creates ~10,000 `broadcast_sends` rows (~10 MB).
- At 10 broadcasts/month, expect ~100 MB/month of `broadcast_sends` data.
- With a 90-day retention purge policy, steady-state `broadcast_sends` size is ~300 MB.

### Recommendation

Supabase **Free tier is sufficient** for early usage and moderate broadcast volumes. Plan to upgrade to the **Pro tier** when your total database size approaches **400 MB** (to maintain headroom below the 500 MB free-tier limit). Monitor database size in the Supabase Dashboard under Settings > Database > Disk Usage.

### Health Check Verification

After deployment, verify the health endpoint:

```bash
# Should return {"status":"healthy","version":"1.0.0","timestamp":"...","checks":{"database":"ok","posthog":"ok|degraded|unconfigured","resend":"ok|degraded|unconfigured"}}
curl -s https://your-app.vercel.app/api/health | jq .

# Verify auth is working (should return 401)
curl -s -o /dev/null -w "%{http_code}" https://your-app.vercel.app/api/broadcasts
# Expected: 401

# Verify webhook endpoint is reachable (should return 401 for missing signature)
curl -s -o /dev/null -w "%{http_code}" -X POST https://your-app.vercel.app/api/webhooks/resend
# Expected: 401
```

### Smoke Tests

Run the full post-deployment smoke test suite using `scripts/smoke-test.sh`. The script takes `APP_URL` as its only argument:

```bash
#!/bin/bash
# scripts/smoke-test.sh — Post-deployment smoke tests for HogCaster
set -euo pipefail

APP_URL="${1:?Usage: scripts/smoke-test.sh <APP_URL>}"
PASS=0
FAIL=0

check() {
  local description="$1"
  local expected="$2"
  local actual="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS: $description (got $actual)"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $description (expected $expected, got $actual)"
    FAIL=$((FAIL + 1))
  fi
}

echo "Running smoke tests against $APP_URL"
echo "--------------------------------------"

# 1. Health endpoint returns 200
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -f "$APP_URL/api/health" || echo "000")
check "Health endpoint returns 200" "200" "$STATUS"

# 2. Auth works — unauthenticated request returns 401
STATUS=$(curl -s -o /dev/null -w '%{http_code}' "$APP_URL/api/broadcasts")
check "Unauthenticated /api/broadcasts returns 401" "401" "$STATUS"

# 3. Webhook endpoint rejects unsigned requests
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$APP_URL/api/webhooks/resend")
check "Unsigned webhook POST returns 401" "401" "$STATUS"

# 4. Static assets load
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -f "$APP_URL/static/htmx.min.js" || echo "000")
check "Static htmx.min.js returns 200" "200" "$STATUS"

echo "--------------------------------------"
echo "Results: $PASS passed, $FAIL failed"

# 5. Inngest registration (manual check)
echo ""
echo "MANUAL CHECK: Verify Inngest function registration"
echo "  -> Open the Inngest dashboard and confirm 'send-broadcast' and 'send-batch' are listed."

if [ "$FAIL" -gt 0 ]; then
  exit 1
fi
```

Run it after each deployment:

```bash
bash scripts/smoke-test.sh https://hogcaster.app
```

## Rollback Procedures

### Vercel Deployment Rollback

Vercel supports instant rollbacks to any previous deployment:

- **Dashboard:** Deployments → select previous deployment → "Promote to Production"
- **CLI:** `vercel rollback` (rolls back to the previous production deployment)

Rollbacks are instant — they swap which deployment serves production traffic. No rebuild required.

### Database Migration Rollback

Database migrations are **forward-only**. There are no automatic rollback scripts.

- **Prevention:** Always test migrations on a preview Supabase project before applying to production
- **If a migration breaks production:** Deploy a corrective migration that undoes the problematic changes (e.g., `ALTER TABLE ... DROP COLUMN`, `DROP INDEX`, etc.)
- **If data was corrupted:** Restore from Supabase point-in-time recovery (available on Pro plan)

### Inngest Function Rollback

Inngest functions are registered on deployment. To rollback:

1. Redeploy the previous commit (via Vercel rollback or `git revert` + push)
2. Inngest picks up the new function definitions on the next sync
3. In-flight function runs continue with their original code; only new invocations use the rolled-back version

### Environment Variable Rollback

1. Revert the variable in the Vercel dashboard (Settings → Environment Variables)
2. Redeploy to pick up the change (Vercel does not auto-redeploy on env var changes)

## See Also

- [Observability Spec](./observability.md) — logging, monitoring, alerting
- [Encryption Spec](../data/encryption.md) — Supabase Vault for API key encryption
- [Authentication Spec](../auth/authentication.md) — Supabase Auth setup
- [Data Schema Spec](../data/schema.md) — migration definitions

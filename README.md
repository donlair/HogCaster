# HogCaster

A single-tenant email broadcast system that connects **PostHog cohorts** to **Resend** for targeted email delivery, with **Inngest** for reliable background job orchestration.

> **Project status (February 7, 2026):** Core platform, APIs, and send pipeline foundation are implemented. Broadcast sends are now preflight-gated and use Inngest orchestrator/worker functions. Remaining work is production hardening (distributed rate limiting, full e2e, load/soak, runbooks).

## Architecture

See [specs/README.md](specs/README.md) for the full system architecture diagram, module dependency graph, and reading guide.

## Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Runtime | [Bun](https://bun.sh) | HTTP server, TypeScript execution |
| Database | [Supabase](https://supabase.com) (Postgres) | Data storage, auth, encryption (Vault) |
| Email | [Resend](https://resend.com) | Transactional email delivery |
| Cohorts | [PostHog](https://posthog.com) | Cohort management, person data |
| Jobs | [Inngest](https://inngest.com) | Background job orchestration, fan-out |
| Hosting | [Vercel](https://vercel.com) | Serverless deployment (Bun runtime) |
| UI | HTMX + server-rendered HTML | No frontend build step |

## Directory Overview

```
hogcaster/
├── api/            Vercel serverless entry points
├── src/            Application source code
│   ├── modules/    Core business logic (DI-wired)
│   ├── pages/      Server-rendered HTML pages
│   ├── routes/     JSON API routes, middleware
│   ├── inngest/    Background job definitions
│   └── lib/        Shared utilities, config, types
├── public/         Static assets (HTMX, CSS)
├── supabase/       Database migrations and config
├── specs/          Architecture specifications
├── research/       API research documents
├── references/     Reference materials
├── scripts/        Development and utility scripts
├── __tests__/      Integration tests
└── e2e/            End-to-end tests
```

## Specifications

All architecture decisions, module contracts, API conventions, and operational procedures are documented in [`specs/`](specs/README.md). Start there for a reading guide organized by role.

## Getting Started

See [specs/ops/deployment.md](specs/ops/deployment.md) for local development setup, environment variables, and deployment instructions.

### Daily Development Commands

```sh
bun install
bun run lint
bun run test
```

### Local Development with Inngest

Run the app and Inngest dev server in separate terminals:

```sh
bun run dev
```

```sh
bun run dev:inngest
```

The Inngest dev server syncs functions from:

`http://localhost:3000/api/inngest`

### Current Implementation Coverage

- Auth (`/api/auth/*`) with first-admin bootstrap flow
- Secret provider abstraction with Supabase Vault and encrypted DB fallback
- Connections management for PostHog and Resend
- Subscriptions + cohorts APIs
- Broadcast CRUD, preview, stats, compliance preflight, send trigger
- Inngest send pipeline foundations:
  - `send-broadcast` streaming orchestrator with run checkpoints
  - `send-batch` claim-based worker using `claim_pending_broadcast_sends`
- Webhooks, unsubscribe flow, retention purge function
- HTMX-backed page routes for auth/setup/settings/broadcasts/subscriptions

## Database Migrations

Migrations are split into ordered files under `supabase/migrations/`:

1. `20260204000001_core_tables.sql`
2. `20260204000002_secrets.sql`
3. `20260204000003_constraints_indexes.sql`
4. `20260204000004_functions_triggers.sql`
5. `20260204000005_rls_policies.sql`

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
bun run lint
bun run lint:fix
bun run format
```

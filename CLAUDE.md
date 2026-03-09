# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

HogCaster — single-tenant email broadcast system connecting PostHog cohorts to Resend, orchestrated by Inngest background jobs. Deployed on Vercel with the Node.js runtime.

## Commands

```bash
pnpm run dev                 # Local dev server
pnpm run dev:inngest         # Inngest dev server
pnpm run test                # All tests (vitest)
pnpm run test:unit           # Unit tests only (src/)
pnpm run test:integration    # Integration tests (__tests__/)
pnpm exec vitest run path/to/file # Single test file
pnpm run typecheck           # tsc --noEmit
pnpm run lint                # Biome lint
pnpm run lint:fix            # Biome auto-fix
pnpm run format              # Biome format
pnpm run test:e2e            # Playwright E2E
```

## Architecture

**Stack:** Node.js 22 + Supabase (Postgres) + Resend + PostHog + Inngest + Vercel + Varlock. UI is HTMX + server-rendered HTML (no frontend build). Testing with Vitest + MSW for HTTP mocking.

**Entry points:**
- `src/index.ts` — local Node HTTP server entry
- `api/public.ts` / `api/private.ts` — Vercel serverless handlers
- `api/inngest.ts` — Inngest endpoint

**Dependency injection:** `src/lib/modules.ts` → `getModules()` is the composition root. All modules are wired here via factory functions with explicit dependencies (no global state). PostHog client is lazy-loaded.

**Module pattern:** Each module in `src/modules/` follows `index.ts` (exports) + `types.ts` + `manager.ts` + co-located `*.test.ts`.

**Result type:** Modules return `Result<T, E>` from `src/lib/result.ts` — use `ok(value)` / `err(error)`, not exceptions.

**Routing:** Manual URL pathname matching in `src/routes/index.ts` — no framework router. Handlers are factory functions receiving DI deps.

**Middleware:** Composed via `src/lib/http.ts` — error handler → CORS → security headers → rate limiting (Upstash + in-memory fallback) → CSRF (double-submit cookie).

**Background jobs (Inngest):** `send-broadcast` (streaming orchestrator), `send-batch` (claim-based worker with retry classification), `purge-expired-data` (retention cleanup).

**Secrets:** Provider abstraction in `src/modules/secrets/` — Supabase Vault (preferred) or encrypted DB fallback, selected via `SECRET_PROVIDER` env var. Varlock + `.env.schema` is the repository env contract, with optional 1Password resolution via `OP_TOKEN` or local desktop auth.

## Live Test Send

To send a real test email through the full pipeline locally:

1. Start both servers in separate terminals: `pnpm run dev` and `pnpm run dev:inngest`
2. Verify Inngest synced functions at http://localhost:8288 (should show 4 functions)
3. Sign up / log in via `POST /api/auth/signup` or `POST /api/auth/login` to get a session cookie
4. POST requests to private APIs require the `X-CSRF-Token` header (value from the `csrf_token` cookie, before the `.` separator)
5. Create a broadcast: `POST /api/broadcasts` with `{ name, subject, bodyMarkdown, cohortId }`
6. Send it: `POST /api/broadcasts/:id/send`
7. Check status: `GET /api/broadcasts/:id` — should transition from `sending` to `sent`

If a broadcast gets stuck in "sending", reset it: `POST /api/broadcasts/:id/reset`

**Test user:** `test@hogcaster.dev` / `LocalTest!2026` (local Supabase only)

**Target cohort for testing:** "Internal Users" (cohort 102814) — sends to don.lair@gmail.com and davelair@gmail.com only.

## Code Style

- Biome: double quotes, trailing commas (es5), semicolons always, space indentation
- TypeScript strict mode
- Zod for validation

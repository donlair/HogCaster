# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

HogCaster — single-tenant email broadcast system connecting PostHog cohorts to Resend, orchestrated by Inngest background jobs. Deployed on Vercel with Bun runtime.

## Commands

```bash
bun run dev                  # Local dev server
bun run dev:inngest          # Inngest dev server
bun run test                 # All tests (vitest)
bun run test:unit            # Unit tests only (src/)
bun run test:integration     # Integration tests (__tests__/)
bunx vitest run path/to/file # Single test file
bun run typecheck            # tsc --noEmit
bun run lint                 # Biome lint
bun run lint:fix             # Biome auto-fix
bun run format               # Biome format
bun run test:e2e             # Playwright E2E
```

## Architecture

**Stack:** Bun + Supabase (Postgres) + Resend + PostHog + Inngest + Vercel. UI is HTMX + server-rendered HTML (no frontend build). Testing with Vitest + MSW for HTTP mocking.

**Entry points:**
- `src/index.ts` — local Bun.serve() entry
- `api/index.ts` — Vercel serverless handler
- `api/inngest.ts` — Inngest endpoint

**Dependency injection:** `src/lib/modules.ts` → `getModules()` is the composition root. All modules are wired here via factory functions with explicit dependencies (no global state). PostHog client is lazy-loaded.

**Module pattern:** Each module in `src/modules/` follows `index.ts` (exports) + `types.ts` + `manager.ts` + co-located `*.test.ts`.

**Result type:** Modules return `Result<T, E>` from `src/lib/result.ts` — use `ok(value)` / `err(error)`, not exceptions.

**Routing:** Manual URL pathname matching in `src/routes/index.ts` — no framework router. Handlers are factory functions receiving DI deps.

**Middleware:** Composed via `src/lib/http.ts` — error handler → CORS → security headers → rate limiting (Upstash + in-memory fallback) → CSRF (double-submit cookie).

**Background jobs (Inngest):** `send-broadcast` (streaming orchestrator), `send-batch` (claim-based worker with retry classification), `purge-expired-data` (retention cleanup).

**Secrets:** Provider abstraction in `src/modules/secrets/` — Supabase Vault (preferred) or encrypted DB fallback, selected via `SECRET_PROVIDER` env var.

**Path alias:** `@/*` maps to `src/*`.

## Code Style

- Biome: double quotes, trailing commas (es5), semicolons always, space indentation
- TypeScript strict mode
- Zod for validation

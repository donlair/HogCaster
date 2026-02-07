# ADR-001: Technology Stack

**Status:** Accepted
**Date:** 2026-02-04

## Context

HogCaster is a broadcast email tool that treats PostHog as the customer data engine. We need to select a technology stack that supports serverless deployment, background job processing, transactional email delivery, and a managed database — while keeping dependencies minimal.

## Decision

| Layer | Technology | Alternative Considered | Why Chosen |
|-------|-----------|----------------------|------------|
| Runtime | **Bun** | Node.js, Deno | Native APIs (fetch, crypto), fast startup for serverless, minimal deps |
| Hosting | **Vercel** | AWS Lambda, Railway, Fly.io | First-class Bun runtime support, easy preview deployments, built-in edge functions |
| Background Jobs | **Inngest** | BullMQ + Redis, Trigger.dev, QStash | Serverless-native (no queue infra), built-in fan-out, rate limiting, retries; has official Resend integration guide |
| Database | **Supabase (Postgres)** | PlanetScale, Neon, raw RDS | Managed Postgres with built-in Auth, RLS, realtime; reduces external dependencies |
| Customer Data | **PostHog API** | Segment, Amplitude | Core product requirement — PostHog is the source of truth for cohorts and persons |
| Email Sending | **Resend** | SendGrid, Postmark, AWS SES | Clean API, native webhook tracking (opens/clicks/bounces), batch API, Inngest integration guide |
| Tracking | **Resend webhooks -> PostHog Events API** | Custom tracking pixels, link wrapping | Eliminates custom tracking infrastructure; Resend handles all engagement tracking natively |
| Router | **Custom `createRouter()` helper** (~50 LOC) | Hono, itty-router | Uses native `URLPattern` (built into Bun); 20 routes don't justify a framework dependency; Hono's context object conflicts with our `RequestContext` pattern |
| Frontend | **HTMX + server-rendered HTML** | React/Next.js, Vue, Svelte | Minimal JS, server-driven UI matches single-tenant model, no build step for frontend |
| Markdown → HTML | **marked** | markdown-it, remark, showdown | Fast, lightweight, GFM support, widely used; email-safe output with inline CSS. Note: variable values are HTML-escaped post-render to prevent XSS from PostHog person properties. Output uses inline styles only (no `<style>` blocks) for email client compatibility. |

## Rationale

### Resend-First Architecture

The most significant architectural decision is delegating all email tracking to Resend rather than building custom tracking infrastructure. This means:

- No custom tracking pixel endpoints
- No link wrapping for click tracking
- No managing tracking infrastructure

Instead, Resend tracks opens/clicks/bounces automatically and fires webhooks that HogCaster forwards to PostHog as events. This dramatically reduces scope for v1.

### Bun-Native Approach

- Use `Bun.serve` patterns where applicable
- Native `fetch` for all HTTP calls (PostHog API, Resend API)
- Native `crypto` for webhook signature verification (HMAC-SHA256)
- Minimize npm dependencies — prefer built-in or single-purpose libs

### Why a Custom Router Over Hono/itty-router

HogCaster has ~20 routes — well within the range where a lightweight custom helper outperforms pulling in a framework:

- **`URLPattern` is native in Bun** — path matching with named groups (`:id`) works out of the box, no polyfill needed.
- **Hono's `Context` object conflicts with `RequestContext`** — Hono wraps `Request` in its own `c` context with `.json()`, `.text()`, etc. Adopting Hono would mean either fighting its context or abandoning our `RequestContext` threading pattern, which all middleware and handlers depend on.
- **itty-router** is minimal but provides no `URLPattern`-based extraction; we'd still write the same param-parsing code.
- **~50 lines of code** — `createRouter()` is a `Map<string, Map<string, Handler>>` keyed by method+pattern. Easy to read, no abstraction debt.

If the route count grows significantly (50+) or we need middleware composition features (nested routers, per-route middleware chains), reconsider Hono at that point.

### Why HTMX Over Other Frontend Approaches

For a single-tenant admin tool with a single user, a JS framework is unnecessary complexity:

| Factor | HTMX | React SPA | Turbo/Hotwire | Unpoly | Alpine.js |
|--------|------|-----------|---------------|--------|-----------|
| Bundle size | ~14KB | 100KB+ | ~80KB | ~40KB | ~15KB |
| Build step | None | Webpack/Vite | None (but Rails-centric) | None | None |
| Server rendering | Built-in (Bun template literals) | Requires SSR setup | Built-in (Turbo Frames) | Built-in (layers) | N/A (client-only) |
| Interactivity | HTML attributes, sufficient for admin UI | Full SPA capability (overkill) | Frames + Streams | Layers + fragments | Reactive data binding |
| Ecosystem coupling | Framework-agnostic | React ecosystem | Strongly Rails-coupled | Framework-agnostic | Framework-agnostic |
| Learning curve | Low | High | Medium (Rails conventions) | Medium | Low |

**Why not Turbo/Hotwire?** Designed for Ruby on Rails. While usable standalone, the conventions and documentation assume a Rails backend. HTMX is server-framework agnostic and pairs naturally with Bun.serve.

**Why not Unpoly?** Similar philosophy to HTMX but with a larger API surface and "layer" abstraction that adds complexity we don't need for a single-tenant admin tool.

**Why not Alpine.js?** Good for client-side reactivity but doesn't provide server-driven partial page updates. Would need to be paired with another tool (like HTMX) for partial page swaps.

HTMX provides all the dynamic behavior needed (partial page updates, form submissions, polling) with zero frontend build tooling.

### Alternatives Analysis: Background Jobs

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Inngest** (chosen) | Serverless, built-in fan-out, throttling, retries, dashboard | Newer platform, vendor lock-in | Best fit for serverless architecture |
| **BullMQ + Redis** | Mature, large community, flexible | Requires Redis infrastructure, not serverless-native | Good but adds infra overhead |
| **Trigger.dev** | Serverless-native, good DX | Smaller ecosystem, less mature than Inngest | Close second |
| **QStash (Upstash)** | Simple HTTP-based, serverless | No built-in fan-out or orchestration | Too minimal for batch sends |

### Alternatives Analysis: Email Providers

| Option | Pros | Cons | Verdict |
|--------|------|------|---------|
| **Resend** (chosen) | Clean API, batch API, webhook tracking, developer-focused | Newer, smaller scale | Best DX for MVP |
| **SendGrid** | Mature, high volume, marketing features | Complex API, heavy SDK | Overkill for v1 |
| **Postmark** | Fast delivery, great for transactional | No batch API, focused on transactional | Wrong category |
| **AWS SES** | Cheapest at scale, reliable | Complex setup, no webhook tracking built-in | Too low-level |

### Webhook Signature Verification

Resend webhooks use Svix for delivery and HMAC-SHA256 for signature verification. **Recommended approach: use the `svix` library** (`new Webhook(secret).verify(body, headers)`) or the Resend SDK (`resend.webhooks.verify()`).

- **`svix` library (recommended)**: Single lightweight dependency that correctly handles the Svix-specific signed content format (`${svix_id}.${svix_timestamp}.${body}`), secret encoding (`whsec_` prefix + base64), and timing-safe comparison. These details are error-prone to implement manually.
- **Native `crypto` (fallback)**: Zero dependency, uses `crypto.createHmac('sha256', ...)` and `crypto.timingSafeEqual()`. Suitable for zero-dependency deployments, but requires careful implementation of Svix's signing scheme — the signed content format and `whsec_` prefix stripping/base64 decoding must exactly match the specification.

**Reconsidered:** The original decision favored manual crypto for minimal dependencies. After review, the Svix signing scheme's specific requirements (non-obvious signed content concatenation, prefixed base64-encoded secrets) make library verification the safer default. Manual crypto is documented as a fallback for cases where zero external dependencies are required.

See [Security Spec](../auth/security.md#signature-verification) for both library and manual implementations.

### Why Supabase Over Standalone Postgres

Supabase bundles Postgres with Auth, RLS, and a management dashboard. Since we need auth anyway (see ADR-002), using Supabase Auth eliminates an entire external dependency (Clerk, Auth0, etc.). RLS can be used to restrict access patterns even in a single-tenant deployment.

### Why Inngest Over BullMQ

BullMQ requires a Redis instance, which adds infrastructure to manage. Inngest is fully serverless:
- No queue infrastructure to provision
- Built-in fan-out pattern for parallel batch sends
- Built-in throttling that matches Resend's rate limits
- Each batch is an independent function run with isolated retries
- Dashboard provides observability into job state without custom tooling

## Consequences

- **Positive:** Minimal infrastructure to manage (Vercel + Supabase + Inngest Cloud)
- **Positive:** Resend-first eliminates custom tracking, reducing v1 scope significantly
- **Positive:** Supabase Auth provides authentication with one dependency (single-tenant model)
- **Negative:** Vendor lock-in to Resend for v1 (mitigated: BYO provider planned for v2+)
- **Negative:** Inngest is a newer platform with smaller community than BullMQ
- **Negative:** Bun on Vercel is newer than Node.js runtime — potential edge cases

## Risk Analysis

### Bun Runtime Risks

Bun is newer than Node.js and may have edge cases in production:

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| API incompatibility with npm packages | Low | Medium | HogCaster uses minimal deps; test thoroughly |
| Vercel Bun runtime bugs | Low | High | Pin runtime version; can fall back to Node.js |
| Missing Node.js API support | Low | Low | Only using standard APIs (fetch, crypto, Buffer) |

**Migration path to Node.js:** If Bun proves unreliable, migrating to Node.js is a ~1-2 day effort:
1. Change `vercel.json` runtime from Bun to Node.js
2. Replace `Bun.serve` with a Node.js HTTP server (e.g., native `http` module or Hono)
3. Replace `bun test` with `vitest` (already compatible)
4. No code changes needed for `fetch`, `crypto`, or `Buffer` — these are available in both runtimes

### Template Literals vs Templating Engines

HogCaster uses tagged template literals for server-rendered HTML instead of a templating engine:

| Approach | Pros | Cons |
|----------|------|------|
| **Template literals** (chosen) | Zero deps, full TypeScript type checking, IDE support, no build step | No template inheritance, manual escaping needed |
| Handlebars | Template inheritance, partials, auto-escaping | Extra dependency, `.hbs` files lose TypeScript support |
| EJS | Embedded JS, familiar syntax | Extra dependency, no type safety in templates |
| Pug | Concise syntax, mixins | Significant learning curve, indentation-sensitive |

Template literals were chosen because:
1. **Type safety** — TypeScript catches errors in templates at compile time
2. **Zero dependencies** — No template engine to install, configure, or update
3. **Refactoring support** — IDE can rename variables across templates automatically
4. **Simplicity** — For a single-tenant admin UI, template inheritance is not needed; a single `layout()` wrapper function is sufficient

### Supabase Vault Justification

API keys are encrypted at rest using Supabase Vault rather than alternatives:

| Approach | Pros | Cons | Verdict |
|----------|------|------|---------|
| **Supabase Vault** (chosen) | Managed by Supabase, no app-level crypto code, key management via pgsodium | Supabase-specific, less portable | Best fit — already committed to Supabase |
| Environment variables | Simple, fast access | Not encrypted at rest, visible in deployment dashboard, no rotation support | Insufficient for API keys |
| AWS Secrets Manager | Industry standard, rotation support | Additional dependency, AWS account required, added latency | Over-engineered for single-tenant |
| HashiCorp Vault | Full-featured secrets management | Significant operational overhead, self-hosted or cloud subscription | Over-engineered for single-tenant |

See [Encryption Spec](../data/encryption.md) for implementation details.

## See Also

- [ADR-002: Multi-Tenancy](./002-multi-tenancy.md)
- [Authentication Spec](../auth/authentication.md) — Supabase Auth implementation
- [Data Schema Spec](../data/schema.md) — database tables
- [Deployment Spec](../ops/deployment.md) — Vercel + Supabase deployment
- [Inngest Research](../../research/inngest.md)
- [Resend Research](../../research/resend.md)
- [PostHog Research](../../research/posthog.md)

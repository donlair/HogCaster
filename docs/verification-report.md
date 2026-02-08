# Implementation Verification Report

**Date:** 2026-02-07
**Project:** HogCaster — Email Broadcast System
**Scope:** Systematic review of all external integrations against official documentation

---

## Summary Table

| # | System | Status | Critical Issues | Recommendations |
|---|--------|--------|----------------|-----------------|
| 1 | Inngest SDK | **WARN** | No `step.run()` usage; GET blocked on serve handler | Add step-based execution; allow GET for introspection |
| 2 | Resend API | **WARN** | Batch body format may be wrong (`{emails:[...]}` vs bare array) | Verify batch format; remove `email.failed` or confirm it exists |
| 3 | Supabase & Vault | **PASS** | None | Verify custom Vault RPC functions exist in DB migrations |
| 4 | PostHog API | **ISSUE** | Pagination broken (page-based vs offset-based); inconsistent path prefix | Fix pagination to use offset; standardize on `/api/projects/` |
| 5 | Svix Webhooks | **PASS** | None | Redundant timestamp check is harmless defense-in-depth |
| 6 | Upstash Redis | **PASS** | None | Consider checking `error` field in pipeline responses |
| 7 | Vercel Config | **WARN** | `buildCommand` duplicates install; deprecated `X-XSS-Protection` | Switch to `bunVersion`, fix buildCommand, broaden header source |
| 8 | CORS | **PASS** | None | Add `Access-Control-Max-Age` and `Expose-Headers` |
| 9 | CSRF | **ISSUE** | Unsigned double-submit cookie; missing `Secure` flag | Implement HMAC-signed tokens per OWASP; add `Secure` flag |
| 10 | CSP | **WARN** | `style-src 'unsafe-inline'`; missing `form-action`, `base-uri` | Add `form-action 'self'`, `base-uri 'self'` |
| 11 | Rate Limiting | **PASS** | None | Add `x-ratelimit-reset` header; consider sliding window |
| 12 | Marked.js | **ISSUE** | Regex-based sanitization; Marked docs recommend DOMPurify | Replace `sanitizeHtml()` with DOMPurify |
| 13 | Zod | **WARN** | `z.string().url()` accepts all URL schemes | Use `.refine()` to restrict to `https://` |
| 14 | TypeScript | **PASS** | None | Consider adding `isolatedModules: true` |
| 15 | Biome | **PASS** | None | Config matches all project conventions |

**Legend:** PASS = correct usage, WARN = minor issues or recommendations, ISSUE = functional or security problem requiring action

---

## Detailed Findings

### 1. Inngest SDK

**Files:** `src/inngest/client.ts`, `src/inngest/index.ts`, `src/inngest/functions/send-broadcast.ts`, `send-batch.ts`, `purge-expired-data.ts`

#### High Severity
- **No `step.run()` usage anywhere.** All three functions run entire logic as single monolithic operations. This negates Inngest's core value of durable, step-based execution with automatic retries and resumption. If the function times out or the server restarts mid-execution, all progress is lost.
- **GET method blocked in serve handler** (`src/inngest/index.ts:25`). Only PUT and POST are allowed. Inngest Dev Server and Cloud need GET for function discovery/registration.

#### Medium Severity
- **`inngest.send()` used instead of `step.sendEvent()`** in `send-broadcast.ts:343` — loses durability guarantees for fan-out events.
- **Bun serve adapter used for Vercel deployment** (`api/inngest.ts`). Should use `inngest/vercel` adapter, or ensure Vercel is configured for Bun runtime.
- **No `onFailure` handler on `send-broadcast`** — no cleanup/alerting when orchestrator permanently fails.
- **Event types not connected to Inngest client** — `AppEvents` type exists but is not wired into the client constructor.

#### Low Severity
- `eventKey` not validated at startup; `inngest.send()` will fail at runtime if undefined.
- Manual `onFailure` typing in `send-batch:382` is fragile.
- Serve handler wraps errors in generic 400, masking Inngest's internal status codes.

---

### 2. Resend API & SDK

**Files:** `src/modules/resend-client/client.ts`, `src/inngest/functions/send-batch.ts`, `src/modules/webhook-processor/processor.ts`

#### Medium Severity
- **Batch request body format** (`client.ts:136`): Sends `{ "emails": [...] }` but Resend's cURL examples and SDK send a bare JSON array `[...]`. The wrapped format may cause 422 errors. Verify which format Resend accepts.

#### Low-Medium Severity
- **`email.failed` webhook type** (`processor.ts:14`): Not documented by Resend. The code path may be dead. Verify or remove.

#### Correct
- Batch size limit (100) enforced at `client.ts:123` and `send-batch.ts:232`. ✓
- Batch response shape `{ data: [{ id }] }` correctly typed. ✓
- `Idempotency-Key` header name correct at `client.ts:129`. ✓
- Rate limit handling (429 + `retry-after`) correct. ✓
- List-Unsubscribe headers RFC 8058 compliant at `send-batch.ts:199-202`. ✓
- Domain API (`GET /domains`) correct. ✓

#### Low Severity
- `validateConnection` type signature in `types.ts:22` requires a parameter the implementation ignores.
- Bounce type classification defaults to "soft" when missing, but all `email.bounced` events may be permanent.

---

### 3. Supabase Client & Vault

**Files:** `src/lib/db.ts`, `src/lib/auth-client.ts`, `src/modules/secrets/vault-provider.ts`, `src/modules/secrets/encrypted-db-provider.ts`

#### Medium Severity (Deployment Dependency)
- **Custom Vault RPC functions required.** The code calls `vault_create_secret`, `vault_update_secret`, `vault_read_secret` via `.rpc()`, but these are not standard Supabase Vault functions. The project must have custom SQL wrapper functions deployed in the `public` schema. Verify they exist in database migrations.
- **`vault_update_secret` parameter names** (`vault-provider.ts:57-60`) use `secret_id` and `new_secret` which differ from the official function's `secret_uuid` and `new_secret_value`. Must match the custom wrapper's signature.

#### Correct
- `createClient()` options (`persistSession: false`, `autoRefreshToken: false`) correct for server-side. ✓
- Service-role vs anon-key separation properly implemented. ✓
- All RPC error handling follows correct `{ data, error }` pattern. ✓
- Auth method signatures (`signInWithPassword`, `signOut`, `resetPasswordForEmail`, `auth.admin.createUser`, `getUser`) all correct. ✓
- Encrypted DB provider uses correct supabase-js query patterns. ✓

---

### 4. PostHog API

**Files:** `src/modules/posthog-client/client.ts`, `src/modules/posthog-client/types.ts`

#### Medium Severity — FUNCTIONAL BUG
- **Pagination is broken** (`client.ts:54-67, 108-111`). The `parseNextPage()` function looks for a `?page=` query parameter in the `next` URL, but PostHog's cohort persons endpoint uses **offset-based** pagination (`?offset=...&limit=...`). This means `url.searchParams.get("page")` returns `null`, pagination silently stops after the first page, and **only the first 100 members of any cohort are ever retrieved**.

#### Medium Severity
- **Inconsistent endpoint path prefix** (`client.ts:72,83` vs `client.ts:111`). `listCohorts` uses `/api/environments/` while `getCohortMembers` uses `/api/projects/`. PostHog's source code shows cohorts are registered on `projects_router` only — the canonical path is `/api/projects/{project_id}/cohorts/`.
- **No rate limit handling.** PostHog rate limits are 240 req/min and 1200 req/hr. The `getAllCohortMembers` generator fires requests as fast as possible with no backoff or 429 retry.

#### Low Severity
- `getCohort` fetches all cohorts instead of using the detail endpoint (`/api/projects/{id}/cohorts/{cohortId}/`).
- `listCohorts` ignores pagination `next` field — cohorts beyond page 1 are dropped.
- `PostHogMember.email` typed at top level but PostHog returns it inside `properties.email`.

---

### 5. Svix Webhook Verification

**File:** `src/modules/webhook-processor/processor.ts`

#### Correct
- `new Webhook(secret)` constructor usage correct. ✓
- `.verify(rawBody, headers)` signature correct with string payload. ✓
- Header names `svix-id`, `svix-timestamp`, `svix-signature` correct. ✓
- Header normalization (lowercasing) is good defensive practice. ✓
- Deduplication via `svix-id` header correct. ✓
- Confirmed: Resend uses Svix for webhook delivery. ✓

#### Low Severity
- Redundant timestamp validation (`processor.ts:142-149`) — Svix library already checks with 5-minute tolerance internally. Custom `maxAgeSeconds` parameter is overridden by Svix's internal check.

---

### 6. Upstash Redis REST API

**File:** `src/routes/middleware/rate-limit.ts`

#### Correct
- Pipeline endpoint `/pipeline` with `Bearer` auth correct. ✓
- Command encoding `[["INCR", key], ["PTTL", key], ["EXPIRE", key, ttl, "NX"]]` correct. ✓
- `EXPIRE NX` correctly implements fixed-window rate limiting. ✓
- Fallback from Upstash to in-memory is solid resilience pattern. ✓

#### Low Severity
- Pipeline `error` field not checked on individual results.
- In-memory store doesn't prune expired entries (mitigated by serverless function recycling).

#### Design Decision (Acceptable)
- Raw REST vs `@upstash/redis` SDK: reasonable trade-off for 3 commands with ~40 lines of code.

---

### 7. Vercel Deployment Configuration

**File:** `vercel.json`

#### Medium Severity
- **`runtime: "@vercel/bun"` per-function** — Vercel docs recommend top-level `"bunVersion": "1.x"` instead. Current approach may miss automatic Bun version updates.

#### Low Severity
- `buildCommand: "bun install"` duplicates `installCommand`. Should be `""` or an actual build step.
- `X-XSS-Protection: 1; mode=block` is deprecated (Chrome removed XSS Auditor in 2019).
- Security headers only apply to `/api/(.*)` source pattern — non-API request paths may miss these headers.
- Missing `$schema` property for IDE validation.

#### Correct
- `maxDuration: 30` within all plan limits. ✓
- Rewrite rules ordered correctly (Inngest before catch-all). ✓
- `regions: ["iad1"]` valid. ✓
- `framework: null` correct for non-framework project. ✓

---

### 8. CORS

**File:** `src/routes/middleware/cors.ts`

#### Correct
- Strict same-origin check with `Vary: Origin`. ✓
- 204 for OPTIONS preflight. ✓
- HTMX headers (`HX-Request`, `HX-Trigger`, etc.) included. ✓

#### Low Severity
- Missing `Access-Control-Max-Age` — browsers send preflight for every non-simple request.
- Missing `Access-Control-Expose-Headers` for `x-ratelimit-*` headers.
- CORS methods/headers set even when origin doesn't match (inert but unnecessary).

---

### 9. CSRF

**File:** `src/routes/middleware/csrf.ts`

#### High Severity — SECURITY
- **Naive (unsigned) double-submit cookie pattern.** Per OWASP, this is vulnerable to subdomain cookie injection. An attacker who can set cookies on a sibling subdomain can inject a known CSRF token into both cookie and header. OWASP recommends HMAC-signed tokens bound to the user's session.

#### Medium Severity
- **Missing `Secure` flag on CSRF cookie** (`csrf.ts:31`). Cookie can be transmitted over HTTP.

#### Correct
- Safe method exemption (GET, HEAD, OPTIONS). ✓
- Path exemptions for webhooks and auth. ✓
- `crypto.randomUUID()` provides adequate randomness. ✓
- `SameSite=Lax` appropriate as defense-in-depth. ✓

---

### 10. CSP / Security Headers

**File:** `src/routes/middleware/security-headers.ts`

#### Medium Severity
- **`style-src 'unsafe-inline'`** weakens CSP. Pragmatic for HTMX but MDN warns it "defeats much of the purpose of having a CSP."

#### Low Severity
- Missing `form-action 'self'` — XSS could inject forms that exfiltrate data.
- Missing `base-uri 'self'` — XSS could inject `<base>` tag to redirect relative URLs.
- Missing `Permissions-Policy` header.
- No CSP `report-uri` or `report-to` configured.

#### Correct
- `default-src 'self'`, `script-src 'self'` (no unsafe-inline for scripts). ✓
- `frame-ancestors 'none'` + `X-Frame-Options: DENY`. ✓
- `Strict-Transport-Security` with 1-year max-age. ✓
- `Referrer-Policy: same-origin`. ✓

---

### 11. Rate Limiting

**File:** `src/routes/middleware/rate-limit.ts`

#### Correct
- Per-route rules (5/hr broadcast, 1000/min webhooks, 100/min general). ✓
- `Retry-After` header on 429 responses per RFC 6585. ✓
- Atomic Upstash pipeline (INCR + PTTL + EXPIRE NX). ✓

#### Low Severity
- `x-ratelimit-*` headers are de facto standard but not IETF draft aligned (`RateLimit` / `RateLimit-Policy`).
- Missing `x-ratelimit-reset` on successful responses.
- Fixed-window allows burst at window boundaries (2x effective rate).
- Shared `"unknown"` bucket for requests without IP headers.

---

### 12. Marked.js (Email Rendering)

**File:** `src/modules/email-renderer/renderer.ts`

#### High Severity — SECURITY
- **Regex-based HTML sanitization is inadequate** (`renderer.ts:15-20`). Marked.js explicitly states it does not sanitize output and recommends DOMPurify. The hand-rolled regex:
  - Only matches double-quoted `on*` event handlers (misses single-quoted and unquoted)
  - Can be bypassed with encoding tricks
  - Missing coverage for `<iframe>`, `<object>`, `<embed>`, `<svg>`, CSS expressions, `data:` URIs

#### Low Severity
- `escapeValues: false` on subject/preheader (`renderer.ts:83-85`) is safe due to downstream escaping in `wrapEmailHtml` but is fragile by design.

#### Correct
- `marked.parse(markdown, { async: false })` usage correct. ✓
- `escapeHtml()` covers all 5 HTML special characters for body interpolation. ✓

---

### 13. Zod Validation

**File:** `src/lib/config.ts`

#### Medium Severity
- **`z.string().url()` accepts all URL schemes** including `javascript:`, `data:`, `file:`. For operator-set env vars the risk is lower, but `z.httpUrl()` (Zod v4) or `.refine()` would be safer. Project uses Zod v3 (^3.24.2).

#### Correct
- `.min(1)` on API keys prevents empty strings. ✓
- Config schema validates minimal required fields. ✓

---

### 14. TypeScript Configuration

**File:** `tsconfig.json`

#### Correct
- `moduleResolution: "Bundler"` compatible with Bun and Vercel. ✓
- Path alias `@/*` → `src/*` correctly configured. ✓
- `strict: true` matches project conventions. ✓
- `noEmit: true` correct for Bun direct execution. ✓
- `target: "ES2022"` appropriate for Bun runtime. ✓

#### Info
- `isolatedModules: true` not set (minor, Bun works without it).

---

### 15. Biome Configuration

**File:** `biome.json`

#### Correct — All conventions match
| Convention | CLAUDE.md | biome.json | Match |
|---|---|---|---|
| Double quotes | ✓ | `quoteStyle: "double"` | ✓ |
| Trailing commas (es5) | ✓ | `trailingCommas: "es5"` | ✓ |
| Semicolons | ✓ | `semicolons: "always"` | ✓ |
| Space indentation | ✓ | `indentStyle: "space"` | ✓ |

---

## Prioritized Action Items

### Must Fix (Functional Bugs)
1. **PostHog pagination** — Fix `parseNextPage()` to extract `offset` parameter instead of `page`. This causes incomplete cohort member retrieval for any cohort with >100 members.

### Should Fix (Security)
2. **Marked.js sanitization** — Replace regex `sanitizeHtml()` with `isomorphic-dompurify` as recommended by Marked.js docs.
3. **CSRF signing** — Implement HMAC-signed double-submit cookies per OWASP. Add `Secure` flag.
4. **CSP hardening** — Add `form-action 'self'` and `base-uri 'self'` directives.

### Should Fix (Correctness)
5. **Inngest GET method** — Allow GET requests in the serve handler for function discovery.
6. **Resend batch format** — Verify whether `{emails:[...]}` or bare array `[...]` is correct; switch to bare array if needed.
7. **PostHog endpoint prefix** — Standardize on `/api/projects/` for all PostHog API calls.

### Should Investigate (Deployment Dependencies)
8. **Vault RPC functions** — Confirm custom SQL wrapper functions exist in database migrations with matching parameter names.
9. **Vercel Bun runtime** — Consider switching from per-function `@vercel/bun` to top-level `bunVersion`.

### Nice to Have (Best Practices)
10. **Inngest `step.run()`** — Wrap key operations in steps for durability, observability, and step-level retries.
11. **Inngest `step.sendEvent()`** — Use instead of `inngest.send()` for durable event delivery.
12. **Zod URL schemes** — Restrict APP_URL/SUPABASE_URL to https:// via `.refine()`.
13. **CORS `Access-Control-Max-Age`** — Reduce preflight overhead.
14. **Rate limit `x-ratelimit-reset`** — Help clients pace requests proactively.

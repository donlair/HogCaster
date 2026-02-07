# Roadmap

## Overview

Scope definition for each HogCaster version, resolved open questions, and deferred decisions.

**Single-tenant:** One HogCaster instance per deployment. No organizations table, no multi-user roles.

## v1.0 MVP — Resend-Only Broadcast Email

### In Scope

- Single admin user authentication (Supabase Auth, email + password)
- First-signup-owns-instance model (signup blocked after first user)
- PostHog connection setup with validation
- Resend connection setup with validation
- Cohort picker (list PostHog cohorts, show member counts)
- Broadcast CRUD (create, read, update, delete drafts)
- Markdown email composer with `{{variable}}` substitution (rendered via `marked`)
- Preview with filtered recipient count
- Send broadcast via Inngest (fan-out, batched, rate-limited)
- Resend webhook handling → PostHog event forwarding
- Automatic bounce/complaint subscription management
- Unsubscribe flow (CAN-SPAM compliant, one-click, RFC 8058 List-Unsubscribe)
- Basic broadcast stats (sent, delivered, opened, clicked, bounced, complained)
- API key encryption at rest (Supabase Vault)
- Webhook signature verification and replay protection
- Health check endpoint

### v1.0 Implementation Phases

The v1.0 features should be built in this order. Each phase builds on the previous one. Duration estimates assume a single developer working full-time.

#### Phase 1 — Foundation (~3-4 days)
- Project scaffolding (Bun, TypeScript, directory structure)
- Supabase schema + migrations (all v1.0 tables)
- Authentication: login, signup, session management
- Health check endpoint (`GET /api/health`)
- Vercel deployment pipeline (vercel.json, CI/CD)
- UI scaffolding: HTMX CDN setup in base layout, base HTML layout template (`src/pages/layout.ts`), page routing scaffolding for all v1.0 routes
- **Milestone:** App deploys, admin can sign up and log in, base layout renders

#### Phase 2 — Connections (~2-3 days)
- PostHog connection setup + API key validation
- Resend connection setup + API key validation
- Supabase Vault integration for encrypted key storage
- Settings page (view/update connections)
- **Security:** API endpoint rate limiting (100 req/min global)
- **Milestone:** Both external services connected and validated

#### Phase 3 — Audiences (~2-3 days)
- Cohort picker (list PostHog cohorts with member counts)
- Subscription table + subscription manager
- Recipient count with subscription filtering (cohort members minus unsubscribed/bounced)
- **Milestone:** Can select audience and see accurate recipient count

#### Phase 4 — Compose (~3-4 days)
- Broadcast CRUD (create, read, update, delete drafts)
- Markdown editor with live HTMX preview
- `{{variable}}` substitution with PostHog person properties
- Email renderer (markdown → HTML + plain text via `marked`)
- **Security:** XSS prevention — HTML-escape all template variable values in rendered output
- **Milestone:** Can compose and preview a broadcast email

#### Phase 5 — Send (~3-4 days)
- Inngest functions: send-broadcast orchestrator + send-batch worker
- Resend batch API integration
- `broadcast_sends` recording with idempotency
- Progress tracking (incremental stats, completion detection)
- **Milestone:** Can send a broadcast to real recipients via Resend

#### Phase 6 — Track (~3-4 days)
- Resend webhook endpoint + signature verification
- Webhook processor (parse, validate, route events)
- Event forwarder → PostHog (transform + capture)
- Bounce/complaint auto-management (subscription status updates)
- Unsubscribe handler (CAN-SPAM compliant, one-click, RFC 8058)
- **Security:** Webhook signature verification (Svix HMAC-SHA256, native `crypto`), replay protection via timestamp validation
- **Milestone:** Webhook events flow through to PostHog, bounces auto-managed

#### Phase 7a — Stats & UI Polish (~2-3 days) *(depends on Phase 6)*
- Broadcast stats dashboard (sent, delivered, opened, clicked, bounced, complained)
- Subscription management UI (view subscribers, search, filter, status)
- Broadcast list page with status filtering and pagination
- Toast notifications for async operations

#### Phase 7b — Error Handling & Edge Cases (~2-3 days) *(can parallelize with 7a)*
- Empty cohort handling (show message, prevent send)
- Resend API failure recovery (retry logic via Inngest)
- Partial batch failure handling (continue remaining batches)
- Rate limit handling (429 responses with Retry-After)
- Connection lost/expired session handling

#### Phase 7c — Testing & Launch Prep (~2-3 days) *(can parallelize with 7a)*
- Manual testing checklist verification (all 26 items)
- E2E test with 10K recipients
- Webhook deduplication verification
- Bounce/complaint auto-management verification
- Performance check (webhook processing < 5s)
- **Milestone:** All features working end-to-end, ready for launch

#### Phase 8 — Automated Testing (~3-4 days)
- Unit tests: email-renderer (markdown conversion, variable substitution, HTML escaping), webhook signature verification
- Integration tests: PostHog client wrapper (cohort fetching, event capture), Resend client wrapper (batch send, error handling)
- E2E test: full broadcast send flow (create broadcast → send → webhook → PostHog event)
- **Milestone:** Automated test suite covers critical paths

**Estimated total: ~25-35 days** (single developer, full-time)

### README Next Steps Cross-Reference

Maps the README's "Next Steps" items to implementation phases:

| README Next Step | Phase |
|-----------------|-------|
| 1. Set up project scaffolding | Phase 1 |
| 2. Implement PostHog connection flow | Phase 2 |
| 3. Implement Resend connection flow | Phase 2 |
| 4. Set up Resend webhook endpoint with signature verification | Phase 6 |
| 5. Build cohort picker + basic broadcast CRUD | Phase 3 + Phase 4 |
| 6. Implement send flow via Inngest | Phase 5 |
| 7. Implement webhook handler → PostHog event forwarding | Phase 6 |
| 8. Build simple UI | Phase 1 (scaffolding) + Phase 7a (polish) |

### Launch Readiness Criteria

- [ ] All 13 manual test items pass (see [Testing Strategy](./testing/strategy.md))
- [ ] Webhook processing completes within 5 seconds of receipt
- [ ] Successfully tested with 10K recipients in a single broadcast
- [ ] Bounce and complaint auto-management verified with test webhooks
- [ ] Unsubscribe flow works end-to-end (link → page → confirmation → subscription updated)
- [ ] Admin signup-lockout verified (second signup attempt rejected)
- [ ] All API keys encrypted at rest via Supabase Vault

### Out of Scope for v1.0

- Scheduled sends (schema field exists, UI/API not implemented)
- Email templates (save & reuse)
- Visual email editor (rich text / drag-and-drop)
- Cohort + property filters (beyond PostHog's cohort membership)
- A/B testing
- Multiple email providers
- GDPR compliance tooling (data export, right to erasure endpoints)
- SSO / SAML
- Custom domains for unsubscribe links
- Email analytics dashboard with charts
- Multi-user / team management
- Audit logging

---

## v1.1 — Templates and Scheduling

### Planned Features

- **Scheduled sends**: Pick date/time for broadcast delivery. Inngest cron triggers send at scheduled time.
- **Email templates**: Save and reuse email templates across broadcasts. `email_templates` table (schema defined in v1.0).
- **Cohort + property filters**: Additional filtering on top of PostHog cohorts (e.g., "cohort X where country = US").
- **Template preview with real recipient data**: Preview email with actual PostHog person properties.

### Schema Prep in v1.0

The `email_templates` table and `broadcasts.scheduled_for` column are defined in v1.0 schema but not exposed in the API or UI.

---

## v2.0 — Advanced Features

### Planned Features

- **Visual email editor**: Drag-and-drop or block-based email builder
- **Full query builder**: Build audiences from PostHog properties and events without pre-defined cohorts
- **Multiple subscription lists/topics**: Beyond single global subscribe/unsubscribe
- **A/B subject line testing**: Send variants, measure open rates, auto-select winner
- **BYO email provider**: Support SendGrid, Postmark, AWS SES as alternatives to Resend

---

## v2+ — Long-Term

- HogQL passthrough for power users (build audiences with HogQL queries)
- More email providers (AWS SES, Mailgun)
- Sync subscription state back to PostHog person properties
- GDPR compliance tooling (data export, erasure API)
- SSO / SAML authentication
- Multi-user team management
- Custom tracking domain

---

## Resolved Open Questions

| # | Question | Answer | Rationale |
|---|----------|--------|-----------|
| 1 | Multi-tenancy model? | Single-tenant: one instance per deployment | Simpler ops, no org scoping needed, matches README |
| 2 | Auth provider? | Supabase Auth | Already in stack, reduces dependencies |
| 3 | Email editor starting point? | Markdown textarea + `{{variable}}` syntax | Simplest possible for MVP; rich editor in v1.1+ |
| 4 | Encryption approach? | Supabase Vault (pgsodium) | Database-level encryption, no app-level key management |

## Deferred Decisions

| Decision | Deferred To | Rationale |
|----------|-------------|-----------|
| Scheduled send implementation | v1.1 | Schema supports it, but UI/API complexity not needed for MVP |
| GDPR compliance endpoints | v2.0 | Requires legal review; document requirements now, implement later |
| BYO email provider abstraction | v2.0 | Resend-first simplifies v1; provider interface designed when needed |
| Visual email editor | v2.0 | High effort, low urgency — textarea is sufficient for power users |
| Multi-user team management | v2+ | Single admin is simpler; revisit based on user demand |

## See Also

- [ADR-001: Tech Stack](./adr/001-tech-stack.md) — technology choices
- [ADR-002: Single-Tenant Model](./adr/002-multi-tenancy.md) — single-tenant decision
- [Authentication Spec](./auth/authentication.md) — single-admin auth model
- [Data Schema Spec](./data/schema.md) — v1.1 prep tables

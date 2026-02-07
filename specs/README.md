# HogCaster Specs

## Overview

> **See also:** [Main README](../README.md) for product overview, architecture diagram, data model, key flows, and API endpoints.

HogCaster is a single-tenant email broadcast system that integrates PostHog cohorts with Resend for email delivery, using Inngest for orchestration.

**Single-tenant:** One instance per deployment. No organizations table, no multi-user roles. Single admin user.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              HogCaster System                                │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌──────────────┐     ┌───────────────────┐     ┌──────────────────────┐   │
│  │   PostHog    │────▶│  broadcast-manager │────▶│       Inngest        │   │
│  │  (cohorts)   │     │   (orchestration)  │     │   (job scheduling)   │   │
│  └──────────────┘     └───────────────────┘     └──────────────────────┘   │
│         │                      │                          │                 │
│         ▼                      ▼                          ▼                 │
│  ┌──────────────┐     ┌───────────────────┐     ┌──────────────────────┐   │
│  │posthog-client│     │ subscription-mgr  │     │    resend-client     │   │
│  │  (API calls) │     │  (opt-in/out)     │     │   (email delivery)   │   │
│  └──────────────┘     └───────────────────┘     └──────────────────────┘   │
│                                                          │                 │
│                                                          ▼                 │
│                               ┌───────────────────────────────────────┐    │
│                               │        webhook-processor              │    │
│                               │    (verify & route events)            │    │
│                               └───────────────────────────────────────┘    │
│                                                          │                 │
│                                                          ▼                 │
│                               ┌───────────────────────────────────────┐    │
│                               │         event-forwarder               │    │
│                               │   (transform → PostHog events)        │    │
│                               └───────────────────────────────────────┘    │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Reading Guide

Start with the foundational decisions, then explore areas relevant to your work.

### Quick Start by Role

| If you're... | Start here | Then read |
|-------------|-----------|-----------|
| **Setting up the project** | [Deployment](./ops/deployment.md) → [Schema](./data/schema.md) | [Authentication](./auth/authentication.md) |
| **Building the send pipeline** | [Broadcast Manager](./modules/broadcast-manager.md) → [Integration Spec](./integration/module-wiring.md) | [Inngest Functions](./modules/inngest-functions.md), [Resend Client](./modules/resend-client.md) |
| **Building webhook handling** | [Webhook Processor](./modules/webhook-processor.md) → [Integration Spec](./integration/module-wiring.md) | [Event Forwarder](./modules/event-forwarder.md), [Subscription Manager](./modules/subscription-manager.md) |
| **Working on the UI** | [Pages and Flows](./ui/pages-and-flows.md) → [API Endpoints](./api/endpoints.md) | [API Conventions](./api/conventions.md) |
| **Building email compose UI** | [Email Renderer](./modules/email-renderer.md) → [Pages and Flows](./ui/pages-and-flows.md) | [API Conventions](./api/conventions.md#content-negotiation) for HTMX patterns |
| **Understanding the full system** | [Main README](../README.md) → [ADR-001: Tech Stack](./adr/001-tech-stack.md) | [Roadmap](./roadmap.md), then module specs as needed |
| **Reviewing security** | [Security](./auth/security.md) → [Encryption](./data/encryption.md) | [Authentication](./auth/authentication.md) |
| **Writing tests** | [Testing Strategy](./testing/strategy.md) | Individual module specs (test doubles sections) |

### Foundational (Read First)

- [ADR-001: Tech Stack](./adr/001-tech-stack.md) — why Bun, Inngest, Supabase, Resend
- [ADR-002: Single-Tenant Model](./adr/002-multi-tenancy.md) — single-tenant deployment decision
- [Roadmap](./roadmap.md) — MVP scope, version plan, resolved open questions

### Research

- [PostHog API](../research/posthog.md) — cohort and person API reference
- [Inngest](../research/inngest.md) — background job patterns
- [Resend](../research/resend.md) — email sending and webhook API

### Auth & Security

- [Authentication](./auth/authentication.md) — Supabase Auth, single admin, sessions
- [Security](./auth/security.md) — threat model, webhooks, XSS, CAN-SPAM, GDPR

### Data Layer

- [Schema](./data/schema.md) — all tables, indexes, RLS, foreign keys, retention
- [Encryption](./data/encryption.md) — Supabase Vault for API keys at rest

### API Layer

- [Conventions](./api/conventions.md) — error format, pagination, rate limiting, content negotiation, auth headers
- [Endpoints](./api/endpoints.md) — complete endpoint reference (JSON + HTMX partials)

### Shared Types

- [Result Type](./shared/result-type.md) — `Result<T, E>` type used by all module interfaces

### Modules

| Spec | Responsibility |
|------|----------------|
| [posthog-client](./modules/posthog-client.md) | Read cohorts/persons, write events to PostHog |
| [resend-client](./modules/resend-client.md) | Send emails via Resend API |
| [broadcast-manager](./modules/broadcast-manager.md) | Broadcast CRUD + send orchestration |
| [subscription-manager](./modules/subscription-manager.md) | Email subscription state tracking |
| [webhook-processor](./modules/webhook-processor.md) | Webhook verification + event parsing |
| [event-forwarder](./modules/event-forwarder.md) | Webhook → PostHog event transform |
| [email-renderer](./modules/email-renderer.md) | Markdown → HTML + template variable substitution |
| [inngest-functions](./modules/inngest-functions.md) | Inngest function definitions (Bun adapter) |
| [unsubscribe-handler](./modules/unsubscribe-handler.md) | Unsubscribe flow (RFC 8058) |

### Integration

- [Module Wiring](./integration/module-wiring.md) — how modules connect at runtime, dispatch chains, tag injection

### UI

- [Pages and Flows](./ui/pages-and-flows.md) — page inventory, components, user flows, states

### Operations

- [Deployment](./ops/deployment.md) — Bun server config, env vars, migrations, CI/CD
- [Observability](./ops/observability.md) — logging, monitoring, alerting, retention, runbooks

### Testing

- [Strategy](./testing/strategy.md) — test pyramid, manual checklist, automation plan

### Project

- [Repo Structure](./repo-structure.md) — directory layout and conventions

## Architectural Principles

1. **Pure Functions** — Business logic as pure functions where possible
2. **Dependency Injection** — External services passed as parameters
3. **No Cross-Module Imports** — Communicate via public interfaces
4. **Types at Boundaries** — Strong TypeScript types on all public APIs
5. **Errors as Values** — `Result<T, E>` types instead of exceptions for expected errors
6. **Thin API Layer** — Handlers parse input, call modules, format output

## Key Reference Tables

### Database Tables Summary

| Table | Purpose | Spec |
|-------|---------|------|
| `posthog_connections` | Single-row PostHog API connection config | [Schema](./data/schema.md#posthog_connections) |
| `resend_connections` | Single-row Resend API connection config | [Schema](./data/schema.md#resend_connections) |
| `subscriptions` | Email subscription state (subscribed/bounced/complained) | [Schema](./data/schema.md#subscriptions) |
| `broadcasts` | Broadcast definitions, status, and stats | [Schema](./data/schema.md#broadcasts) |
| `broadcast_sends` | Individual send audit log, updated by webhooks | [Schema](./data/schema.md#broadcast_sends) |
| `webhook_events` | Processed webhook event IDs for idempotent deduplication (30-day retention) | [Schema](./data/schema.md#webhook_events) |
| `soft_bounces` | Soft bounce tracking for threshold-based unsubscription | [Schema](./data/schema.md#soft_bounces) |
| `admin_config` | Single-row table enforcing single-admin constraint | [Schema](./data/schema.md#admin_config) |
| `email_templates` | Email templates (v1.1 — not used in MVP) | [Schema](./data/schema.md#email_templates) |

### Resend-to-PostHog Event Mapping

| Resend Webhook Event | PostHog Event | Subscription Impact |
|---------------------|---------------|-------------------|
| `email.sent` | `email_sent` | None |
| `email.delivered` | `email_delivered` | None |
| `email.opened` | `email_opened` | None |
| `email.clicked` | `email_clicked` | None |
| `email.bounced` | `email_bounced` | Hard: `bounced`; Soft: track count |
| `email.complained` | `email_complained` | `complained` |
| `email.delivery_delayed` | `email_delivery_delayed` | None |
| `email.failed` | `email_failed` | None |

### Template Variables Reference

| Variable | Source | Example |
|----------|--------|---------|
| `{{email}}` | PostHog person `email` property | `jane@acme.com` |
| `{{first_name}}` | PostHog person `first_name` property | `Jane` |
| `{{last_name}}` | PostHog person `last_name` property | `Doe` |
| `{{distinct_id}}` | PostHog distinct ID | `user_123` |
| `{{property.X}}` | Any PostHog person property | `{{property.company}}` → `Acme Corp` |

Missing variables resolve to empty string. Variables are HTML-escaped in body HTML, not in subject or plain text. See [Email Renderer](./modules/email-renderer.md) for details.

> Variables support default values: `{{first_name | default: "there"}}`. If the variable is undefined, null, or empty string, the default is used. See [Email Renderer](./modules/email-renderer.md#default-values) for full syntax.

## Data Flows

### Broadcast Creation
```
User creates broadcast → broadcast-manager stores broadcast
                       → validates cohort exists via posthog-client
                       → schedules Inngest job for send time
```

### Broadcast Execution
```
Inngest triggers send → broadcast-manager fetches cohort members
                      → subscription-manager filters unsubscribed
                      → email-renderer converts markdown → HTML + variables
                      → resend-client sends emails (rate-limited)
                      → posthog-client records send events
```

### Webhook Processing
```
Resend webhook arrives → webhook-processor verifies signature
                       → webhook-processor parses event
                       → event-forwarder transforms to PostHog format
                       → posthog-client captures event
                       → subscription-manager updates state (bounces/complaints)
```

## Error Handling Strategy

1. **Validation Errors** — Return 422, log at INFO
2. **External Service Errors** — Return Result error, retry via Inngest, log at WARN
3. **Infrastructure Errors** — Propagate for Inngest retry, log at ERROR
4. **Programming Errors** — Throw exception, log at ERROR with stack trace

All operations are idempotent for safe retries. See [API Conventions](./api/conventions.md) for error response format.

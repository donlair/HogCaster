# ADR-002: Single-Tenant Deployment Model

**Status:** Accepted
**Date:** 2026-02-04

## Context

HogCaster needs a deployment model. The question: should HogCaster be single-tenant (one instance per deployment) or multi-tenant (multiple orgs sharing one deploy)?

## Decision

**Single-tenant: one instance per deployment.** There is no organizations table, no org scoping, and no multi-user roles. One admin user owns the instance.

## Rationale

### Why Single-Tenant

1. **Simplicity.** No RLS policies, no org_id on every table, no JWT custom claims for org scoping. Dramatically reduces schema and code complexity for the MVP.
2. **Matches the target user.** HogCaster is for PostHog power users who want to send broadcast emails from their own PostHog instance. Each deployment maps 1:1 to a PostHog project.
3. **Security by isolation.** Each deployment is fully isolated — no risk of data leakage between organizations.
4. **Easier self-hosting.** Users can deploy their own instance without worrying about shared infrastructure.

### Auth Model

- Supabase Auth with email/password
- First user to sign up becomes the admin (single-user instance)
- All `/api/*` routes require a valid Supabase session
- No roles, no invites, no team management in v1.0

### Data Model Implications

- No `organizations` table
- No `users` table (Supabase Auth handles the single user)
- No `invites` table
- No `org_id` foreign key on any table
- Connection tables (`posthog_connections`, `resend_connections`) are single-row tables
- `UNIQUE(email)` on subscriptions (not `UNIQUE(org_id, email)`)

### Deployment Model

Each HogCaster instance is a separate deployment:

```
instance-a.vercel.app
  └── Own Vercel deployment
  └── Own Supabase project
  └── Own Inngest app
  └── Own PostHog + Resend connections

instance-b.vercel.app
  └── Separate everything
```

## Consequences

- **Positive:** Much simpler schema, auth, and code
- **Positive:** Full isolation between deployments
- **Positive:** Easy to reason about — no cross-tenant concerns
- **Negative:** Each user needs their own Supabase project and Vercel deployment
- **Negative:** No shared infrastructure cost savings
- **Negative:** Multi-tenant would need to be built later if HogCaster becomes a hosted SaaS

## Migration Path to Multi-Tenant

If HogCaster becomes a hosted SaaS product (v2+), the migration path from single-tenant to multi-tenant:

1. **Add `organizations` table** with org_id
2. **Add `org_id` column** to all data tables (broadcasts, subscriptions, etc.)
3. **Backfill `org_id`** from existing single-tenant data
4. **Update RLS policies** to scope by org_id from JWT claims
5. **Add team management** (users table, roles, invitations)
6. **Update all queries** to filter by org_id

This migration is non-trivial but well-understood. The single-tenant schema is a subset of the multi-tenant schema, so no data model conflicts exist.

### Alternatives Comparison

| Model | Pros | Cons | Verdict |
|-------|------|------|---------|
| **Single-tenant** (chosen) | Simple schema, full isolation, easy self-hosting | Each user needs own infrastructure | Best for MVP |
| **Multi-tenant shared DB** | Cost efficient, single deployment | Complex RLS, data leak risk, noisy neighbor | Too complex for MVP |
| **Multi-tenant schema-per-org** | Good isolation, shared infra | Schema migration complexity, connection pooling issues | Overkill |
| **Hybrid (shared app, separate DBs)** | Isolation with shared compute | Complex deployment, multiple Supabase projects | Future option for enterprise |

## Deferred

- **Multi-tenant SaaS model**: If HogCaster becomes a hosted product (v2+)
- **Team management**: Multiple users per instance with roles (v2+)
- **Shared deployments**: Single deployment serving multiple orgs (v2+)

## See Also

- [Authentication Spec](../auth/authentication.md)
- [Data Schema Spec](../data/schema.md)

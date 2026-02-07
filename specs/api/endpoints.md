# API Endpoints Spec

## Overview

Complete reference for all HogCaster HTTP endpoints. Every endpoint is listed with its method, path, auth requirement, request/response schemas, and error codes.

**Single-tenant:** No org scoping. All authenticated endpoints operate on the single instance's data.

See [API Conventions](./conventions.md) for error format, pagination, rate limiting, and content negotiation patterns.

## Authentication

All authenticated endpoints require a Supabase JWT passed as a Bearer token:

```
Authorization: Bearer <supabase_jwt>
```

The JWT is issued by Supabase Auth on login/signup. It contains the user's ID and role. The server validates the JWT on every request using `supabase.auth.getUser()`. Tokens expire after 1 hour; the client refreshes them using the refresh token. See [Authentication Spec](../auth/authentication.md) for session lifecycle details.

## Error Response Format

All error responses follow the format defined in [API Conventions](./conventions.md#error-response-format):

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description",
    "details": [{ "field": "subject", "message": "Required" }]
  }
}
```

## Status Transitions

### Broadcast Status State Machine

```
draft ──sendNow()──▶ sending ──all batches complete──▶ sent
                       │
                       └──fatal error──▶ failed
```

| From | To | Trigger | HTTP Endpoint |
|------|----|---------|---------------|
| `draft` | `sending` | `POST /api/broadcasts/:id/send` | 202 Accepted |
| `sending` | `sent` | Last batch completes (atomic counter) | — (Inngest) |
| `sending` | `failed` | Fatal error or >50% batch failure | — (Inngest) |

### Subscription Status Transitions

```
(new) ──first email──▶ subscribed ──user request──▶ unsubscribed
                          │
                          ├──hard bounce──▶ bounced
                          ├──soft bounce threshold──▶ soft_bounced
                          └──spam complaint──▶ complained
```

| From | To | Trigger |
|------|----|---------|
| (none) | `subscribed` | First broadcast send (lazy creation) |
| `subscribed` | `unsubscribed` | User clicks unsubscribe link |
| `subscribed` | `bounced` | `email.bounced` webhook (hard bounce) |
| `subscribed` | `soft_bounced` | 3 soft bounces within 7 days |
| `subscribed` | `complained` | `email.complained` webhook |
| `unsubscribed` | `subscribed` | Admin resubscribes via PATCH |
| `soft_bounced` | `subscribed` | Recovery window expires (7 days) |

---

## Auth Endpoints

### POST /api/auth/signup

Create the admin account. Only works once — blocked after the first user signs up.

- **Auth:** None
- **Request:**
  ```json
  {
    "email": "admin@example.com",
    "password": "securepassword"
  }
  ```
- **Response (201):**
  ```json
  {
    "data": {
      "user": { "id": "usr_123", "email": "admin@example.com" },
      "session": { "accessToken": "eyJ...", "refreshToken": "..." }
    }
  }
  ```
- **Errors:** 403 (instance already has an admin), 422 (validation)

### POST /api/auth/login

Authenticate and receive session tokens.

- **Auth:** None
- **Request:**
  ```json
  { "email": "admin@example.com", "password": "securepassword" }
  ```
- **Response (200):**
  ```json
  {
    "data": {
      "user": { "id": "usr_123", "email": "admin@example.com" },
      "session": { "accessToken": "eyJ...", "refreshToken": "..." }
    }
  }
  ```
- **Errors:** 401 (invalid credentials)

### POST /api/auth/logout

End the current session.

- **Auth:** Bearer token
- **Response (200):**
  ```json
  { "data": { "ok": true } }
  ```
- **HTMX Response:** Returns `HX-Redirect: /login` header
- **Behavior:** Calls `supabase.auth.signOut()`, invalidates refresh token, clears session cookies.
- **Errors:** 401 (not authenticated), 500 (logout failed)

### POST /api/auth/reset-password

Request a password reset email.

- **Auth:** None
- **Request:**
  ```json
  { "email": "admin@example.com" }
  ```
- **Response (200):**
  ```json
  { "data": { "message": "If an account exists, a reset email has been sent." } }
  ```
- **Errors:** None (always returns 200 to prevent email enumeration)

---

## Connection Endpoints

### GET /api/connections

Get current PostHog and Resend connection status.

- **Auth:** Bearer token
- **Response (200):**
  ```json
  {
    "data": {
      "posthog": {
        "connected": true,
        "instanceUrl": "https://us.posthog.com",
        "projectId": "12345"
      },
      "resend": {
        "connected": true,
        "fromEmail": "news@example.com",
        "fromName": "Example News"
      }
    }
  }
  ```
- **Note:** API keys are never returned in responses.

### POST /api/connections/posthog

Save or update PostHog connection.

- **Auth:** Bearer token
- **Request:**
  ```json
  {
    "instanceUrl": "https://us.posthog.com",
    "apiKey": "phx_...",
    "projectId": "12345"
  }
  ```
- **Response (200):**
  ```json
  { "data": { "connected": true, "instanceUrl": "https://us.posthog.com", "projectId": "12345" } }
  ```
- **Behavior:** Validates the API key by calling PostHog API before saving. Encrypts `apiKey` via Supabase Vault.
- **Errors:** 401, 422 (validation), 502 (PostHog API unreachable)

### DELETE /api/connections/posthog

Remove PostHog connection.

- **Auth:** Bearer token
- **Response:** 204 No Content
- **Errors:** 401, 404 (no connection exists)

### POST /api/connections/resend

Save or update Resend connection.

- **Auth:** Bearer token
- **Request:**
  ```json
  {
    "apiKey": "re_...",
    "fromEmail": "news@example.com",
    "fromName": "Example News"
  }
  ```
- **Response (200):**
  ```json
  { "data": { "connected": true, "fromEmail": "news@example.com", "fromName": "Example News" } }
  ```
- **Behavior:** Validates the API key by calling Resend API before saving. Encrypts `apiKey` via Supabase Vault. Webhook signing secret is configured as env var (`RESEND_WEBHOOK_SECRET`).
- **Errors:** 401, 422, 502 (Resend API unreachable)

### DELETE /api/connections/resend

Remove Resend connection.

- **Auth:** Bearer token
- **Response:** 204 No Content
- **Errors:** 401, 404

---

## Broadcast Endpoints

### GET /api/broadcasts

List broadcasts.

- **Auth:** Bearer token
- **Query:** `limit`, `offset`, `status` (optional filter)
- **Response (200):**
  ```json
  {
    "data": [
      {
        "id": "bc_123",
        "name": "January Newsletter",
        "status": "draft",
        "cohortId": "123",
        "stats": { "totalRecipients": 0, "sent": 0, "delivered": 0 },
        "createdAt": "2026-01-15T10:00:00Z"
      }
    ],
    "pagination": { "total": 12, "limit": 20, "offset": 0, "hasMore": false }
  }
  ```

### POST /api/broadcasts

Create a new broadcast (draft).

- **Auth:** Bearer token
- **Request:**
  ```json
  {
    "name": "January Newsletter",
    "cohortId": "123",
    "subject": "Your January Update",
    "bodyMarkdown": "# Hello {{first_name}}!\n\nHere's your update."
  }
  ```
- **Response (201):**
  ```json
  {
    "data": {
      "id": "bc_456",
      "name": "January Newsletter",
      "status": "draft",
      "cohortId": "123",
      "cohortName": "Active Users",
      "subject": "Your January Update",
      "bodyMarkdown": "# Hello {{first_name}}!\n\nHere's your update.",
      "fromEmail": "news@example.com",
      "fromName": "Example News",
      "replyTo": null,
      "stats": { "totalRecipients": 0, "sent": 0, "delivered": 0, "opened": 0, "clicked": 0, "bounced": 0, "complained": 0, "failed": 0 },
      "createdAt": "2026-02-04T12:00:00.000Z",
      "updatedAt": "2026-02-04T12:00:00.000Z"
    }
  }
  ```
- **Behavior:** Validates cohort exists via PostHog API. Stores `bodyMarkdown`; `bodyHtml` is generated at send time.
- **Errors:** 401, 422, 502 (cohort validation failed)

### GET /api/broadcasts/:id

Get broadcast details including stats.

- **Auth:** Bearer token
- **Response (200):**
  ```json
  {
    "data": {
      "id": "bc_456",
      "name": "January Newsletter",
      "status": "sent",
      "cohortId": "123",
      "cohortName": "Active Users",
      "subject": "Your January Update",
      "bodyMarkdown": "# Hello {{first_name}}!",
      "fromEmail": "news@example.com",
      "fromName": "Example News",
      "replyTo": null,
      "sentAt": "2026-02-04T14:30:00.000Z",
      "stats": {
        "totalRecipients": 500,
        "sent": 498,
        "delivered": 485,
        "opened": 210,
        "clicked": 45,
        "bounced": 8,
        "complained": 2,
        "failed": 5
      },
      "createdAt": "2026-02-04T12:00:00.000Z",
      "updatedAt": "2026-02-04T14:30:00.000Z"
    }
  }
  ```
- **Errors:** 401, 404

### PATCH /api/broadcasts/:id

Update a broadcast. Only allowed when status is `draft`.

- **Auth:** Bearer token
- **Request:** Partial broadcast fields (name, subject, bodyMarkdown)
- **Response (200):** Updated broadcast object
- **Errors:** 401, 404, 409 (not in draft state), 422

### DELETE /api/broadcasts/:id

Delete a broadcast. Only allowed when status is `draft` or `sent`.

- **Auth:** Bearer token
- **Response:** 204 No Content
- **Behavior:** Cascades to delete associated `broadcast_sends` records.
- **Errors:** 401, 404, 409 (broadcast is currently sending)

### POST /api/broadcasts/:id/send

Trigger immediate send for a broadcast.

- **Auth:** Bearer token
- **Response (202):**
  ```json
  { "data": { "broadcastId": "bc_456", "status": "sending" } }
  ```
- **Behavior:** Transitions status to `sending`, triggers Inngest `broadcast/send` event.
- **Errors:** 401, 404, 409 (not in draft state)

### GET /api/broadcasts/:id/stats

Get send statistics for a broadcast.

- **Auth:** Bearer token
- **Response (200):**
  ```json
  {
    "data": {
      "totalRecipients": 500,
      "sent": 498,
      "delivered": 485,
      "opened": 210,
      "clicked": 45,
      "bounced": 8,
      "complained": 2,
      "failed": 5
    }
  }
  ```
- **Errors:** 401, 404

---

## Audience Endpoints

### GET /api/cohorts

List PostHog cohorts (proxied through PostHog API).

- **Auth:** Bearer token
- **Response (200):**
  ```json
  {
    "data": [
      { "id": "123", "name": "Active Users", "count": 1500, "isStatic": false },
      { "id": "456", "name": "Trial Users", "count": 320, "isStatic": true }
    ]
  }
  ```
- **Errors:** 401, 502 (PostHog API error)

### GET /api/cohorts/:id/count

Get recipient count for a cohort after subscription filtering.

- **Auth:** Bearer token
- **Response (200):**
  ```json
  {
    "data": {
      "cohortId": "123",
      "totalMembers": 1500,
      "subscribedMembers": 1423,
      "excludedMembers": 77
    }
  }
  ```
- **Errors:** 401, 404 (cohort not found), 502

---

## Subscription Endpoints

### GET /api/subscriptions

List subscriptions.

- **Auth:** Bearer token
- **Query:** `limit`, `offset`, `status` (optional filter), `search` (email search)
- **Response (200):**
  ```json
  {
    "data": [
      {
        "id": "sub_123",
        "email": "user@example.com",
        "posthogDistinctId": "user_456",
        "status": "subscribed",
        "createdAt": "2026-01-01T00:00:00Z"
      }
    ],
    "pagination": { "total": 1500, "limit": 20, "offset": 0, "hasMore": true }
  }
  ```

### PATCH /api/subscriptions/:id

Update subscription status (admin action).

- **Auth:** Bearer token
- **Request:**
  ```json
  { "status": "unsubscribed" }
  ```
- **Response (200):** Updated subscription object
- **Errors:** 401, 404, 422

---

## HTMX Partial Endpoints

These endpoints return HTML fragments for HTMX partial page updates. They respond to the same paths as the JSON API but return HTML when the request includes the `HX-Request` header.

### GET /api/broadcasts/:id/preview

Render an email preview with sample variable data.

- **Auth:** Bearer token
- **Headers:** `HX-Request: true`
- **Response (200):** HTML fragment containing the rendered email preview
- **Errors:** 401, 404

### GET /api/cohorts (HTMX)

Return cohort list as HTML `<option>` elements for the cohort picker dropdown.

- **Auth:** Bearer token
- **Headers:** `HX-Request: true`
- **Response (200):** HTML `<option>` elements

### GET /api/cohorts/:id/count (HTMX)

Return recipient count as an HTML fragment for inline display.

- **Auth:** Bearer token
- **Headers:** `HX-Request: true`
- **Response (200):** HTML fragment with count display

### GET /api/broadcasts/:id/stats (HTMX)

Return broadcast stats as an HTML fragment for real-time polling.

- **Auth:** Bearer token
- **Headers:** `HX-Request: true`
- **Response (200):** HTML fragment with stats dashboard

---

## Webhook Endpoints

### POST /api/webhooks/resend

Receive Resend webhook events.

- **Auth:** HMAC-SHA256 signature verification via Svix headers (no Bearer token)
- **Headers:** `svix-id`, `svix-timestamp`, `svix-signature`
- **Request:** Raw JSON body (Resend webhook payload — must preserve raw body for signature verification)
- **Response:** 200 (processed), 202 (queued), 400 (invalid payload), 401 (invalid signature)
- **Signature verification:** The signed content format is `${svix-id}.${svix-timestamp}.${rawBody}`. The webhook secret (`RESEND_WEBHOOK_SECRET`) uses a `whsec_` prefix and base64 encoding. **Recommended:** Use the `svix` library (`new Webhook(secret).verify(body, headers)`) or Resend SDK (`resend.webhooks.verify()`) for verification. See [Security Spec](../auth/security.md#signature-verification) for full details.
- **Behavior:** Verifies signature, checks for duplicate event IDs, updates `broadcast_sends`, forwards events to PostHog, triggers subscription updates for bounces/complaints.

---

## Unsubscribe Endpoints

### GET /unsubscribe/:sendId

Render unsubscribe confirmation page.

- **Auth:** None (public)
- **Response:** 200 (HTML page), 404 (invalid sendId), 410 (already unsubscribed)

### POST /unsubscribe/:sendId

Confirm unsubscription.

- **Auth:** None (public)
- **Response:** 200 (HTML success page), 404 (invalid sendId)
- **Behavior:** Updates subscription status, fires `email_unsubscribed` PostHog event.

---

## Health Check

### GET /api/health

Health check endpoint for monitoring.

- **Auth:** None
- **Response (200):**
  ```json
  {
    "status": "healthy",
    "version": "1.0.0",
    "timestamp": "2026-02-04T12:00:00Z"
  }
  ```

---

## Enum Definitions

### Broadcast Status

| Value | Description |
|-------|-------------|
| `draft` | Being edited, not yet sent |
| `sending` | Currently sending via Inngest |
| `sent` | All batches completed |
| `failed` | Fatal error during send |
| `scheduled` | (v1.1) Scheduled for future send |
| `paused` | (v1.1) Manually paused during send |

### Subscription Status

| Value | Description |
|-------|-------------|
| `subscribed` | Active, will receive emails |
| `unsubscribed` | Opted out by user or admin |
| `bounced` | Hard bounce — email address invalid |
| `soft_bounced` | Temporary bounce — suppressed until recovery window expires |
| `complained` | Marked as spam — requires admin override to resubscribe |

### Broadcast Send Status

| Value | Description |
|-------|-------------|
| `pending` | Created, not yet sent to Resend |
| `sent` | Accepted by Resend |
| `delivered` | Delivered to recipient inbox |
| `bounced` | Bounced (hard or soft) |
| `complained` | Reported as spam |
| `failed` | Send failed (e.g., quota exceeded) |
| `skipped` | Not sent (unsubscribed, invalid email, etc.) |

## Pagination Defaults

All list endpoints use these defaults unless overridden by query parameters:

| Parameter | Default | Maximum | Description |
|-----------|---------|---------|-------------|
| `limit` | 20 | 100 | Items per page |
| `offset` | 0 | — | Items to skip |
| `sort` | `created_at` | — | Sort field |
| `order` | `DESC` | — | Sort direction |

---

## Endpoint Summary

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /api/auth/signup | None | Register (first user only) |
| POST | /api/auth/login | None | Login |
| POST | /api/auth/reset-password | None | Password reset |
| POST | /api/auth/logout | Bearer | End session |
| GET | /api/connections | Bearer | Connection status |
| POST | /api/connections/posthog | Bearer | Save PostHog connection |
| DELETE | /api/connections/posthog | Bearer | Remove PostHog connection |
| POST | /api/connections/resend | Bearer | Save Resend connection |
| DELETE | /api/connections/resend | Bearer | Remove Resend connection |
| GET | /api/broadcasts | Bearer | List broadcasts |
| POST | /api/broadcasts | Bearer | Create broadcast |
| GET | /api/broadcasts/:id | Bearer | Get broadcast |
| PATCH | /api/broadcasts/:id | Bearer | Update broadcast |
| DELETE | /api/broadcasts/:id | Bearer | Delete broadcast |
| POST | /api/broadcasts/:id/send | Bearer | Send broadcast |
| GET | /api/broadcasts/:id/stats | Bearer | Get broadcast stats |
| GET | /api/broadcasts/:id/preview | Bearer | Preview email (HTML partial) |
| GET | /api/cohorts | Bearer | List cohorts |
| GET | /api/cohorts/:id/count | Bearer | Get filtered count |
| GET | /api/subscriptions | Bearer | List subscriptions |
| PATCH | /api/subscriptions/:id | Bearer | Update subscription |
| POST | /api/webhooks/resend | Signature | Webhook receiver |
| GET | /unsubscribe/:sendId | None | Unsubscribe page |
| POST | /unsubscribe/:sendId | None | Confirm unsubscribe |
| GET | /api/health | None | Health check |

## See Also

- [API Conventions Spec](./conventions.md) — error format, pagination, rate limiting, content negotiation
- [Authentication Spec](../auth/authentication.md) — auth details
- [Data Schema Spec](../data/schema.md) — database tables backing these endpoints
- [Broadcast Manager Spec](../modules/broadcast-manager.md) — broadcast CRUD and send logic
- [Subscription Manager Spec](../modules/subscription-manager.md) — subscription operations

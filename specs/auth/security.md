# Security Spec

## Overview

Security considerations for HogCaster covering threat model, webhook integrity, input sanitization, email compliance, and data protection.

**Single-tenant:** No cross-org data isolation concerns. Single admin user per instance.

## Threat Model

### Assets to Protect

| Asset | Sensitivity | Storage |
|-------|------------|---------|
| PostHog API keys | High | Encrypted via Supabase Vault |
| Resend API keys | High | Encrypted via Supabase Vault |
| Webhook signing secrets | High | Environment variable |
| User email addresses | Medium | Plaintext in DB (needed for queries) |
| Broadcast content | Low | Plaintext in DB |
| Session tokens (JWTs) | High | Client-side (cookies/localStorage) |

### Threat Categories

1. **Unauthorized access** — accessing the admin interface without authentication
2. **Credential theft** — database compromise exposing API keys
3. **Webhook forgery** — fake webhook events modifying send state
4. **Webhook replay** — replaying legitimate webhooks to cause duplicate processing
5. **XSS via personalization** — injecting scripts through template variables
6. **Email abuse** — sending spam through compromised accounts
7. **Cross-Site Request Forgery (CSRF)** — tricking the admin's browser into making authenticated requests

### Mitigations

| Threat | Mitigation | Spec Reference |
|--------|-----------|----------------|
| Unauthorized access | Supabase Auth + single-admin model | [Authentication](./authentication.md) |
| Credential theft | Supabase Vault encryption at rest | [Encryption](../data/encryption.md) |
| Webhook forgery | HMAC-SHA256 signature verification | Below |
| Webhook replay | Timestamp validation + event deduplication | Below |
| XSS via personalization | HTML escaping of variable values | Below |
| Email abuse | Rate limiting + auth | [API Conventions](../api/conventions.md) |
| CSRF | SameSite=Lax cookies + double-submit CSRF token | [Below](#csrf-protection), [API Conventions](../api/conventions.md#csrf-protection) |

## Webhook Security

### Webhook Secret Storage

The webhook signing secret is stored as an environment variable (`RESEND_WEBHOOK_SECRET`), not in Supabase Vault. Rationale:

- **Synchronous access required**: Every incoming webhook must verify its HMAC signature immediately. A Vault lookup would add database round-trip latency on this hot path.
- **System-level config**: Unlike PostHog/Resend API keys (which are user-entered credentials), the webhook secret is infrastructure config set once during deployment.
- **Consistent with Assets table**: See the Assets to Protect table above — webhook signing secrets are listed as environment variable storage.

See [Deployment Spec](../ops/deployment.md) for setup instructions.

### Signature Verification

All incoming Resend webhooks are verified using HMAC-SHA256 signatures (via Svix).

#### Recommended: Library-Based Verification

Use the `svix` package or Resend SDK for webhook verification. These libraries handle the Svix-specific signed content format, secret decoding, and timing-safe comparison correctly:

```typescript
// Option 1: Svix library (recommended)
import { Webhook } from 'svix';

const wh = new Webhook(process.env.RESEND_WEBHOOK_SECRET!); // Library handles whsec_ prefix stripping internally
const payload = wh.verify(rawBody, {
  'svix-id': headers['svix-id'],
  'svix-timestamp': headers['svix-timestamp'],
  'svix-signature': headers['svix-signature'],
});

// Option 2: Resend SDK
import { Resend } from 'resend';
const resend = new Resend('re_...');
const payload = resend.webhooks.verify(rawBody, headers);
```

Library verification is preferred because the Svix signature scheme has several details that are easy to get wrong manually: the signed content format (`${svix-id}.${svix-timestamp}.${body}`), the `whsec_` prefix stripping, and the base64 secret decoding.

#### Manual Verification (Alternative)

For deployments that require zero external dependencies, the verification can be implemented manually. **Note:** The signed content and secret handling must exactly match the Svix specification:

1. Extract `svix-id`, `svix-timestamp`, `svix-signature` from headers
2. Verify timestamp is within 5 minutes (replay protection)
3. Construct signed payload: `${svix-id}.${svix-timestamp}.${rawBody}`
4. Strip the `whsec_` prefix from the webhook secret and base64-decode to get raw HMAC key bytes
5. Compute HMAC-SHA256 with the decoded key
6. Compare using timing-safe comparison to prevent timing attacks

```typescript
import { timingSafeEqual } from 'crypto';

function verifyWebhookSignature(
  rawBody: string,
  headers: { 'svix-id': string; 'svix-timestamp': string; 'svix-signature': string },
  secret: string,
  maxAgeSeconds: number = 300
): boolean {
  // Check timestamp freshness
  const timestamp = parseInt(headers['svix-timestamp']);
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > maxAgeSeconds) return false;

  // Construct signed content per Svix spec
  const signedPayload = `${headers['svix-id']}.${headers['svix-timestamp']}.${rawBody}`;

  // Decode secret: strip 'whsec_' prefix, then base64-decode to raw bytes
  const secretBytes = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const expectedSignature = crypto
    .createHmac('sha256', secretBytes)
    .update(signedPayload)
    .digest('base64');

  // Timing-safe comparison
  const providedSigs = headers['svix-signature'].split(' ');
  return providedSigs.some(sig => {
    const sigValue = sig.split(',')[1];
    if (!sigValue) return false;
    const a = Buffer.from(expectedSignature);
    const b = Buffer.from(sigValue);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
```

### Source IP Filtering (Optional)

For additional defense-in-depth, firewall rules or reverse proxy configurations can restrict webhook requests to Resend's published source IPs:

**IPv4 addresses:**
- `44.228.126.217`
- `50.112.21.217`
- `52.24.126.164`
- `54.148.139.208`

**IPv6 range:**
- `2600:1f24:64:8000::/52`

This is an optional security hardening measure. HMAC signature verification (described above) is the primary authentication mechanism and is **required**. IP filtering provides an additional layer of protection against attackers who don't control these specific source IPs.

**Trade-offs:**
- **Pro:** Reduces attack surface by blocking non-Resend IPs before signature verification
- **Con:** Requires infrastructure configuration (firewall rules, WAF, load balancer)
- **Con:** Resend may add/change IPs in the future (monitor their documentation)

See [Deployment Spec](../ops/deployment.md) for firewall configuration examples.

### Webhook Idempotency

Resend may deliver the same webhook multiple times. HogCaster deduplicates using the `webhook_events` table:

1. On each incoming webhook, check if `svix-id` (event ID) exists in `webhook_events`
2. If exists, return 200 immediately (skip processing)
3. If new, insert into `webhook_events` and process
4. Purge records older than 30 days via scheduled job

See [Data Schema](../data/schema.md) for the `webhook_events` table definition.

> **Note:** The `webhook_events` table deduplicates incoming **Resend webhooks** on the synchronous processing path. Inngest-native idempotency (event `id` field, function-level `idempotency` config) applies to the **broadcast send path**, not the webhook path. These are separate mechanisms for separate data flows — webhook dedup prevents re-processing inbound status updates, while Inngest dedup prevents re-triggering outbound email sends.

### Webhook Response Codes

| Code | Meaning | Resend Behavior |
|------|---------|----------------|
| 200 | Processed | No retry |
| 202 | Queued | No retry |
| 3xx | Redirect | **Treated as failure** — Resend retries |
| 400 | Invalid payload | No retry |
| 401 | Invalid signature | No retry |
| 500 | Processing error | Resend retries |

Always return 200/202 for successfully received webhooks even if downstream processing fails (to prevent infinite retries). Queue failures for async retry via Inngest.

**Critical: Avoid 3xx Redirects**

Svix (the underlying webhook delivery system used by Resend) treats 3xx redirect responses as delivery failures. If your webhook endpoint returns a redirect, Svix will retry the webhook indefinitely until it exhausts the retry schedule (up to 6 retries).

Common causes of accidental redirects:
- Trailing slash redirects (e.g., `/api/webhooks/resend` → `/api/webhooks/resend/`)
- HTTP → HTTPS redirects applied globally
- Domain redirects (e.g., `www.example.com` → `example.com`)
- Redirecting authentication middleware incorrectly applied to webhook route

**Mitigation:** Ensure the `/api/webhooks/resend` route:
- Returns 2xx status codes directly without any redirect
- Is exempt from any redirecting middleware (trailing slash normalization, HTTPS enforcement)
- Is registered in Resend with the exact URL that responds (including protocol, domain, path, and trailing slash)

See [Deployment Spec](../ops/deployment.md#avoiding-redirects-on-webhook-endpoint) for load balancer and proxy configuration.

### Webhook Source IP Allowlisting (Optional)

For additional security hardening, you can configure your firewall or load balancer to only accept webhook requests from Resend's known source IP addresses.

**Resend webhook source IPs:**
- IPv4: `44.228.126.217`, `50.112.21.217`, `52.24.126.164`, `54.148.139.208`
- IPv6: `2600:1f24:64:8000::/52`

**Implementation notes:**
- IP allowlisting is **optional** — webhook signature verification (HMAC-SHA256) is the primary security mechanism
- If using a firewall/load balancer, allowlist these IPs for the `/api/webhooks/resend` endpoint only
- IP allowlisting provides defense-in-depth by blocking webhook forgery attempts before they reach the application
- Resend may update these IPs with advance notice — monitor the [Resend webhooks documentation](https://resend.com/docs/dashboard/webhooks/introduction) for changes

See [Deployment Spec](../ops/deployment.md#webhook-ip-allowlisting-optional) for platform-specific configuration examples.

## HTML Escaping for Personalization

Template variables (e.g., `{{firstName}}`, `{{properties.company}}`) contain user-provided data from PostHog person properties. These values must be HTML-escaped before insertion into email HTML to prevent XSS.

### Escaping Strategy

**Decision: Always escape variable values when rendering HTML templates.**

```typescript
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
```

The email renderer applies `escapeHtml()` to all variable values before substitution into the HTML output (after Markdown → HTML conversion via `marked`). Subject lines and plain text do not need HTML escaping.

### Why Escape

Even in email HTML (which has limited script execution compared to web pages):
- Some email clients may render inline scripts or event handlers
- HTML injection could break email layout
- Defense in depth — escape at the rendering boundary

### Markdown Security

The `marked` library is configured with `gfm: true` and `breaks: true`. Since broadcast content is authored by the admin (not external users), raw HTML in markdown is acceptable. However, variable values from PostHog are always escaped.

See [Email Renderer Spec](../modules/email-renderer.md) for implementation details.

## Email Header Injection Prevention

### Attack Vector

If `from_name` or `reply_to` fields contain CRLF characters (`\r\n`), an attacker could inject additional email headers (e.g., BCC, additional recipients).

### Mitigation

Validate all email header fields for CRLF injection during Zod validation:

```typescript
const emailHeaderString = z.string().refine(
  (val) => !/[\r\n]/.test(val),
  { message: 'Value must not contain line breaks (header injection prevention)' }
);

const createBroadcastSchema = z.object({
  // ... other fields ...
  fromName: emailHeaderString.max(255).optional(),
  replyTo: z.string().email().pipe(emailHeaderString).optional(),
});
```

Additionally, Resend validates these fields server-side — this is a defense-in-depth measure.

## Content Security Policy

For HTML page responses, include a Content Security Policy header:

```typescript
const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",  // HTMX requires inline scripts
  "style-src 'self' 'unsafe-inline'",   // Inline styles for email preview
  "img-src 'self' data:",               // Allow data URIs for email preview
  "connect-src 'self'",                 // HTMX requests to same origin
  "frame-ancestors 'none'",             // Prevent framing (clickjacking)
  "form-action 'self'",                 // Forms only submit to same origin
].join('; ');
```

This is set via Vercel's `headers` configuration in `vercel.json` or via response headers in the Bun handler.

## Input Sanitization

### API Request Validation

All request bodies are validated with Zod schemas before processing. This prevents:
- SQL injection (parameterized queries + Zod type validation)
- NoSQL injection (not applicable — Postgres only)
- Type confusion (Zod enforces types at runtime)

### Email Address Validation

Email fields are validated with Zod's `.email()` validator. Additionally, the Resend API validates email addresses at send time.

## CAN-SPAM Compliance

HogCaster's email sending complies with CAN-SPAM requirements:

| Requirement | Implementation |
|-------------|---------------|
| Unsubscribe mechanism | One-click unsubscribe link in every email |
| No auth for unsubscribe | `/unsubscribe/{sendId}` is public (no login required) |
| Process within 10 days | Processed immediately on click |
| Honor for 30+ days | Unsubscribed status persists indefinitely |
| Accurate from address | `fromEmail` validated against Resend verified domains |
| Physical address | Admin responsible for including in email content |
| No deceptive subject | Application responsibility (no enforcement by HogCaster) |

### List-Unsubscribe Header

Emails include RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post` headers:

```
List-Unsubscribe: <https://hogcaster.app/unsubscribe/{sendId}>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

This enables one-click unsubscribe in email clients that support it (Gmail, Apple Mail, etc.). See [Unsubscribe Handler Spec](../modules/unsubscribe-handler.md) for full details.

### Unsubscribe Endpoint Protection

The `/unsubscribe/{sendId}` endpoint is public (no auth required) for CAN-SPAM compliance, but must be protected against abuse:

| Protection | Implementation | Rationale |
|-----------|----------------|-----------|
| Rate limiting | 10 requests per IP per minute | Prevents brute-force enumeration of send IDs |
| UUID send IDs | `broadcast_sends.id` is UUID v4 | 2^122 possible values — infeasible to guess (already enforced by schema) |
| Consistent responses | Always return HTTP 200 for both valid and invalid send IDs | Prevents enumeration — attacker cannot distinguish valid from invalid IDs |
| No info leakage | Error messages never reveal whether a send ID exists | Generic "unsubscribe processed" message for all requests |
| Abuse logging | Log IP, User-Agent, and request count at `info` level | Enables detection of enumeration attempts or bot traffic |

**Implementation notes:**

- The `GET /unsubscribe/{sendId}` page renders the same confirmation UI regardless of whether the send ID exists. If the ID is invalid, the `POST` confirmation simply returns a success message (no-op).
- Rate limiting is applied via the same in-memory token bucket used for API rate limiting, with a separate bucket keyed by IP address for the unsubscribe path.
- The rate limit of 10/min per IP is generous enough for legitimate use (a user clicking multiple unsubscribe links) but prevents automated enumeration.

## Security Event Logging

The following security-relevant events must be logged at `warn` or `error` level:

| Event | Log Level | Context Fields |
|-------|-----------|---------------|
| Failed login attempt | `warn` | `email` (redacted), `ip`, `userAgent` |
| Webhook signature verification failure | `warn` | `svixId`, `ip`, `eventType` |
| CSRF token mismatch | `warn` | `ip`, `path`, `method` |
| Rate limit exceeded | `info` | `ip`, `path`, `limit`, `remaining` |
| Vault decryption failure | `error` | `secretId`, `operation` |
| Admin signup blocked (instance already claimed) | `warn` | `email` (redacted), `ip` |

These logs enable detection of brute-force attacks, webhook forgery attempts, and infrastructure issues.

### Secrets-in-Logs Policy

The following values must **never** appear in application logs, error messages, or API responses:

| Secret | Protection |
|--------|-----------|
| PostHog API key | Never logged; Vault UUID logged instead |
| Resend API key | Never logged; Vault UUID logged instead |
| `RESEND_WEBHOOK_SECRET` | Never logged |
| Supabase service role key | Never logged |
| JWT tokens | Never logged in full; log token prefix only if needed |
| User passwords | Never logged |
| Decrypted Vault secrets | Never logged; log operation + secret ID only |

Email addresses are redacted in production logs using the `redactEmail()` utility. See [Observability Spec](../ops/observability.md#pii-redaction).

## Incident Response: API Key Compromise

If a PostHog or Resend API key is suspected to be compromised:

### Immediate Actions

1. **Rotate the key** in the external service dashboard (PostHog or Resend)
2. **Update the connection** in HogCaster (/settings page) with the new key
3. **Review audit trail**: Check Resend dashboard for unauthorized sends; check PostHog for unauthorized event captures

### Investigation

1. Check application logs for unusual API patterns
2. Review Supabase logs for direct database access
3. Check if the Vault secret was accessed outside normal application flow

### Prevention

- API keys are encrypted at rest via Supabase Vault
- The Bun server uses service role key (not exposed to client)
- API keys are never returned in API responses or logged

## GDPR Considerations (Deferred)

Full GDPR compliance is deferred beyond v1.0 but documented here for future work:

- **Right to erasure**: Need endpoint to delete all data for a given email/person
- **Data portability**: Need export endpoint for subscription data
- **Consent tracking**: Currently no explicit consent record beyond subscription state
- **DPA with Supabase**: Required for EU data processing
- **Data residency**: Supabase region selection for EU data

## Security Response Headers

Every HTTP response from HogCaster includes the following security headers, configured in `vercel.json` for production and applied by middleware for local development:

| Header | Value | Purpose |
|--------|-------|---------|
| `X-Content-Type-Options` | `nosniff` | Prevents MIME type sniffing |
| `X-Frame-Options` | `DENY` | Prevents clickjacking via iframes |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` | Enforces HTTPS for 1 year |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limits referrer information leakage |
| `Content-Security-Policy` | See below | Restricts resource loading |

### Content-Security-Policy (Tailored for HTMX)

```
default-src 'self';
script-src 'self' 'unsafe-inline';
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
connect-src 'self';
frame-ancestors 'none';
form-action 'self';
```

- `'unsafe-inline'` for `script-src` is required because HTMX uses inline event handlers and the `hx-headers` attribute on `<body>`
- `'unsafe-inline'` for `style-src` is required for inline styles in the email preview panel
- `frame-ancestors 'none'` duplicates `X-Frame-Options: DENY` for broader browser support

### Implementation

For Vercel, these headers are set in `vercel.json` (see [Deployment Spec](../ops/deployment.md)). For local development, apply via middleware:

```typescript
function addSecurityHeaders(response: Response): Response {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('Content-Security-Policy', CSP_HEADER);
  return response;
}
```

### RLS Policies

Row Level Security policies are defined in [Data Schema Spec](../data/schema.md). RLS provides defense-in-depth: even if the application layer has a bug, the database enforces access control. HogCaster uses the `service_role` key for server-side operations (bypassing RLS) and the `anon` key is not used for data access.

## Webhook Secret Rotation

### `RESEND_WEBHOOK_SECRET` Rotation Procedure

If the webhook signing secret needs to be rotated (e.g., suspected compromise):

1. **Generate new secret in Resend Dashboard:**
   - Go to Resend Dashboard → Webhooks → Your Endpoint
   - Click "Roll Secret" (Resend supports dual-active secrets during rotation)

2. **Update the environment variable:**
   - In Vercel: Settings → Environment Variables → Update `RESEND_WEBHOOK_SECRET`
   - Trigger a redeployment so the new value takes effect

3. **Verification window:**
   - During rotation, Resend sends webhooks signed with both the old and new secret
   - The current implementation verifies against a single secret, so update quickly to minimize the window

4. **Confirm new secret is active:**
   - Trigger a test webhook from Resend Dashboard
   - Verify it processes successfully (check application logs)

5. **Revoke old secret:**
   - After confirming the new secret works, the old secret is automatically invalidated by Resend after the rotation window

**Future improvement:** Support verifying against multiple secrets simultaneously to enable zero-downtime rotation.

## Session Security

- JWTs issued by Supabase Auth with short expiry (1 hour)
- Refresh tokens with longer expiry (7 days)
- HttpOnly, Secure, SameSite=Lax cookies for UI sessions
- Token rotation on refresh
- Logout invalidates refresh token

## CSRF Protection

### Attack Vector

HogCaster uses cookie-based authentication (Supabase Auth JWTs in HttpOnly cookies) with HTMX for form submissions. Without CSRF protection, a malicious site could trick the admin's browser into making authenticated requests (e.g., sending a broadcast, modifying connections).

### Defense Layers

#### Layer 1: SameSite=Lax Cookies (Baseline)

All session cookies use `SameSite=Lax`, which prevents cookies from being sent on cross-origin POST requests. This blocks most CSRF attacks but does not protect against subdomain attacks or `GET`-based state changes.

#### Layer 2: Double-Submit CSRF Token

For defense in depth, HogCaster uses the double-submit cookie pattern:

1. **Token generation**: Server sets a `csrf_token` cookie containing a cryptographically random value (generated via `crypto.randomUUID()`)
2. **Token delivery**: The cookie is `SameSite=Lax`, `Secure`, and **not** `HttpOnly` (JavaScript must read it)
3. **Client sends token**: HTMX is configured to include the token as an `X-CSRF-Token` header on all requests via `hx-headers` on `<body>`
4. **Server validates**: Middleware compares the `X-CSRF-Token` header value against the `csrf_token` cookie value

```typescript
// HTMX configuration on <body>
<body hx-headers='{"X-CSRF-Token": "${csrfToken}"}'>
```

```typescript
// Server-side validation middleware
function validateCsrf(req: Request): boolean {
  const cookieToken = parseCookies(req).csrf_token;
  const headerToken = req.headers.get('X-CSRF-Token');
  return cookieToken !== undefined && cookieToken === headerToken;
}
```

### Exempt Endpoints

These routes are exempt from CSRF validation:

| Route | Reason |
|-------|--------|
| `/api/webhooks/resend` | Authenticated via HMAC signature, not cookies |
| `/unsubscribe/*` | Public endpoint, no auth required |
| `/api/auth/login` | Pre-authentication; no session cookie exists yet |
| `/api/auth/signup` | Pre-authentication; no session cookie exists yet |
| All `GET` / `OPTIONS` requests | Safe methods — no state changes |

### CSRF Token Refresh

The CSRF token cookie is set on the first authenticated response and refreshed:
- **On login:** A new CSRF token is generated and set as a cookie
- **On each request:** The existing token is reused (not rotated per-request, to avoid breaking HTMX's cached `hx-headers`)
- **On logout:** The CSRF token cookie is cleared

Token lifetime matches the session — when the session expires, the CSRF token is no longer valid.

### See Also

- [API Conventions](../api/conventions.md#csrf-protection) — token delivery, header format, HTMX integration

## API Key Requirements

### PostHog API Key Requirements

HogCaster requires two PostHog keys:

1. **Personal API Key** (Read-Only) for fetching data:

| Scope | Required For | Operations |
|-------|-------------|------------|
| `cohort:read` | Listing cohorts and fetching members (used by Subscription Manager) | `GET /api/environments/:id/cohorts` |
| `person:read` | Fetching members and person properties (used by Subscription Manager) | `GET /api/environments/:id/persons` |
| `query:read` | HogQL queries (v2 roadmap) | `POST /api/projects/:id/query` |

2. **Project API Key** (Write-Only) for capturing events:

| Scope | Required For | Operations |
|-------|-------------|------------|
| N/A | Capturing email tracking events (public endpoint) | `POST /capture`, `POST /batch` |

**Validation during setup:** When the admin provides a PostHog API key, the connection setup flow must test actual capabilities — not just key validity. The `validateConnection()` method should:

1. Call `GET /api/environments/:id/cohorts?limit=1` to verify `cohort:read` scope
2. If the call succeeds with 200, the key has sufficient permissions
3. If it returns 403, the key is valid but missing required scopes — return a specific error message

```typescript
// In connection setup handler
const validation = await posthog.validateConnection();
if (!validation.ok) {
  if (validation.error.code === 'UNAUTHORIZED') {
    return { error: 'Invalid API key' };
  }
  if (validation.error.statusCode === 403) {
    return { error: 'API key is missing required scopes. Ensure cohort:read and person:read are enabled.' };
  }
}
```

**PostHog Key Security Note:** PostHog participates in GitHub's secret scanning program to detect leaked keys. While HogCaster only uses Personal API Keys (`phx_` prefix) and Project API Keys (`phc_` prefix), developers should be aware that PostHog monitors for multiple key types:

| Prefix | Key Type | Action on GitHub Exposure |
|--------|----------|--------------------------|
| `phx_` | Personal API key | Admins notified, key auto-revoked |
| `phs_` | Secret key (feature flag local evaluation) | Admins notified |
| `pha_` | OAuth access token | Admins notified |
| `phr_` | OAuth refresh token | Admins notified |

If a HogCaster Personal API Key is accidentally committed to a public repository, PostHog will automatically revoke it. Follow the [Key Rotation Procedures](#key-rotation-procedures) to generate and configure a new key.

### Resend API Key Requirements

HogCaster requires a **Resend API Key** with sending permission:

| Capability | Required For | Operations |
|-----------|-------------|------------|
| Send emails | Broadcast delivery | `POST /emails`, `POST /emails/batch` |
| Read domains | Domain verification check | `GET /domains` |
| Manage webhooks | Webhook endpoint registration | `POST /webhooks`, `GET /webhooks` |

**Validation during setup:** The `validateConnection()` method should:

1. Call `GET /domains` to verify the key has read access
2. Verify at least one domain is verified (required for sending)
3. If the key can list domains but none are verified, return a warning

```typescript
// In connection setup handler
const validation = await resend.validateConnection();
// Also check domain verification status
const domains = await resend.listDomains();
if (domains.ok && domains.value.every(d => d.status !== 'verified')) {
  return { warning: 'No verified domains found. You must verify a domain in Resend before sending.' };
}
```

### Key Rotation Procedures

If an API key is compromised:

1. **PostHog:** Generate a new Personal API Key in PostHog Settings → Personal API Keys
2. **Resend:** Generate a new API Key in Resend Dashboard → API Keys
3. **Update in HogCaster:** Navigate to /settings, update the connection with the new key
4. **Revoke old key:** Delete the compromised key in the respective dashboard

The old Vault secret is automatically replaced when the connection is updated. See [Encryption Spec](../data/encryption.md) for Vault details.

## API Rate Limiting

### General API Rate Limits

HogCaster applies rate limiting to all API endpoints to prevent abuse and protect system resources. Limits are enforced via an in-memory token bucket algorithm (sufficient for single-tenant, single-process deployment).

| Scope | Limit | Window | Implementation |
|-------|-------|--------|---------------|
| API requests (global) | 100 requests | per minute | Token bucket, in-memory |
| Broadcast sends | 5 sends | per hour | Token bucket, in-memory |
| Webhook receiver | 1000 requests | per minute | Token bucket, in-memory |
| Unsubscribe endpoint | 10 requests per IP | per minute | Token bucket, keyed by IP |
| Login attempts | 5 attempts | per minute | Token bucket, keyed by IP |

### Rate Limit Response

When a request exceeds the rate limit:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 30
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1706968800

{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Try again in 30 seconds."
  }
}
```

All responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` headers for client-side rate limit awareness.

### Login Rate Limiting

Login attempts are rate limited per IP address to prevent brute-force attacks:

- **Limit:** 5 attempts per minute per IP
- **Response:** 429 with `Retry-After` header
- **Logging:** Failed attempts logged at `warn` level (see Security Event Logging)

See [API Conventions](../api/conventions.md#rate-limiting) for the full rate limiting specification and implementation details.

### PostHog API Rate Limits

When calling the PostHog API, HogCaster must respect PostHog's rate limits:

| Endpoint Type | PostHog Limit | HogCaster Handling |
|--------------|---------------|-------------------|
| Cohort/Persons API | 240 req/min | 100ms delay between pagination requests |
| Capture API | No hard limit (spike detection monitoring) | Batch captures via `/batch/` endpoint |

**Note on Spike Detection:** While PostHog's Capture API has no enforced rate limit, PostHog monitors capture volume for unusual usage spikes. When detected, spike detection sends billing alerts to organization admins but does **not** throttle or reject API requests. For bulk historical imports, use the `historicalMigration: true` flag (see [PostHog Client Spec](../modules/posthog-client.md#event-capture)) to ensure ordered processing of events timestamped at least 48 hours in the past.

On 429 responses from PostHog, HogCaster respects the `Retry-After` header and implements exponential backoff. See [PostHog Research](../../research/posthog.md#rate-limits-and-pagination).

### Resend API Rate Limiting

Resend enforces a 2 requests/second default rate limit on their batch API. HogCaster respects this via Inngest's throttle configuration on the `send-batch` function. See [Inngest Functions Spec](../modules/inngest-functions.md#rate-limiting-configuration) for the implementation.

**Important:** Inngest's `throttle` is lossless — excess function runs are queued (in FIFO order), not skipped. Events are still stored by Inngest regardless. This ensures all emails are eventually sent even under rate pressure.

## See Also

- [Encryption Spec](../data/encryption.md) — Supabase Vault encryption details
- [Authentication Spec](./authentication.md) — single-admin auth model
- [Webhook Processor Spec](../modules/webhook-processor.md) — webhook processing implementation
- [Email Renderer Spec](../modules/email-renderer.md) — template rendering and escaping
- [Unsubscribe Handler Spec](../modules/unsubscribe-handler.md) — unsubscribe flow
- [Inngest Functions Spec](../modules/inngest-functions.md) — rate limiting and throttle configuration

# API Conventions Spec

## Overview

This spec defines the standard patterns for HogCaster's HTTP API: error format, pagination, rate limiting, auth headers, validation, content negotiation, and CORS.

**Single-tenant:** No org scoping. Rate limits are global per instance, not per org.

## Bun.serve Routing and Middleware

### Router Pattern

HogCaster uses a lightweight router mounted on `Bun.serve`. Routes are registered declaratively and dispatched by path + method matching:

```typescript
// src/routes/index.ts
const router = createRouter();

// Each route registers a path, method, and handler function
router.get('/api/broadcasts', broadcastHandlers.list);
router.post('/api/broadcasts', broadcastHandlers.create);
// ... see module-wiring.md for full route table
```

### RequestContext

Every request handler and middleware receives a `RequestContext` object that carries per-request state. This is the canonical mechanism for threading auth, params, and services through the request lifecycle.

```typescript
// src/lib/types.ts
interface RequestContext {
  auth?: { userId: string; email: string };   // Set by auth middleware
  params: Record<string, string>;             // Route params extracted by URLPattern
  requestId: string;                          // UUID v4, set by requestId middleware
  modules: Modules;                           // Injected module instances
  logger: RequestLogger;                      // Request-scoped logger (includes requestId)
}
```

**Handler signature:**

```typescript
type Handler = (req: Request, ctx: RequestContext) => Promise<Response>;
```

**Middleware signature:**

```typescript
type Middleware = (req: Request, ctx: RequestContext, next: () => Promise<Response>) => Promise<Response>;
```

**Rules:**
- Middleware mutates `ctx` in place (e.g., `ctx.auth = { ... }`). No properties are attached to `req`.
- `ctx.params` is populated by the router before the handler executes, using `URLPattern` named groups.
- `ctx.modules` is set once at request entry from the composition root closure.

### Route Parameter Extraction

The router uses `URLPattern` (native in Bun) to extract named groups from the URL path into `ctx.params`:

```typescript
// Inside createRouter() — after matching a route pattern
const match = pattern.exec(url);
ctx.params = match?.pathname?.groups ?? {};
```

Handler example:

```typescript
// GET /api/broadcasts/:id
async function handleGetBroadcast(req: Request, ctx: RequestContext): Promise<Response> {
  const result = await ctx.modules.broadcastManager.get(ctx.params.id);
  if (!result.ok) return handleModuleError(result.error, req);
  return renderPage(broadcastDetailTemplate(result.value), req);
}
```

### Middleware Chain

Middleware is applied in order on every request. Each middleware can short-circuit by returning a Response:

```typescript
// src/routes/index.ts (middleware composition)
type Middleware = (req: Request, ctx: RequestContext, next: () => Promise<Response>) => Promise<Response>;

// Applied in this order — see specs/repo-structure.md "Middleware Stack" for
// ordering enforcement mechanisms (numbered annotations, integration test).
const middlewareStack: Middleware[] = [
  corsMiddleware,          // Add CORS headers to all responses
  securityHeadersMiddleware, // Add X-Content-Type-Options, HSTS, etc.
  csrfMiddleware,          // Validate CSRF token on state-changing requests
  rateLimitMiddleware,     // Enforce per-route rate limits
  authMiddleware,          // Validate Bearer token / session cookie
];
```

**Middleware ordering enforcement:** See [Repo Structure — Middleware Stack](../repo-structure.md#middleware-stack) for the canonical ordering definition and enforcement mechanisms (numbered annotations, mandatory integration test).

### Auth Middleware

The auth middleware extracts and validates the Supabase JWT from either a Bearer token or session cookie:

```typescript
async function authMiddleware(req: Request, ctx: RequestContext, next: () => Promise<Response>): Promise<Response> {
  // Skip auth for public routes
  if (isPublicRoute(req.url)) return next();

  // Extract token from Authorization header or cookie
  const token = extractToken(req);
  if (!token) {
    return Response.json({ error: { code: 'UNAUTHORIZED', message: 'Missing authentication' } }, { status: 401 });
  }

  // Validate with Supabase Auth
  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return Response.json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' } }, { status: 401 });
  }

  // Attach user to request context (never attach properties to req)
  ctx.auth = { userId: user.id, email: user.email! };
  return next();
}

// Public routes that skip auth middleware
const PUBLIC_ROUTES = [
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/reset-password',
  '/api/webhooks/resend',    // Authenticated via HMAC signature
  '/unsubscribe/',           // Public unsubscribe pages
  '/api/health',
];
```

### Webhook Security Middleware

Resend webhooks bypass session auth but require HMAC signature verification:

```typescript
async function verifyWebhookSignature(req: Request): Promise<boolean> {
  const rawBody = await req.text();
  const svixId = req.headers.get('svix-id');
  const svixTimestamp = req.headers.get('svix-timestamp');
  const svixSignature = req.headers.get('svix-signature');

  if (!svixId || !svixTimestamp || !svixSignature) return false;

  // Verify timestamp freshness (5-minute window)
  const timestamp = parseInt(svixTimestamp);
  if (Math.abs(Date.now() / 1000 - timestamp) > 300) return false;

  // Verify HMAC-SHA256 signature using Svix format:
  // - Signed content: `${svixId}.${svixTimestamp}.${rawBody}`
  // - Secret: strip `whsec_` prefix, base64-decode to get raw HMAC key
  // - Compare signatures using timing-safe comparison
  // Prefer using the `svix` library or `resend.webhooks.verify()` over manual implementation.
  return verifyHmac(rawBody, { svixId, svixTimestamp, svixSignature }, process.env.RESEND_WEBHOOK_SECRET!);
}
```

**Verification approach:** Use the `svix` package (`new Webhook(secret).verify(body, headers)`) or Resend SDK (`resend.webhooks.verify()`) as the primary verification method. Manual HMAC is available as a fallback for zero-dependency deployments. See [Security Spec](../auth/security.md#signature-verification) for both library and manual implementations.

## Authentication Header

All authenticated endpoints require a Supabase JWT:

```
Authorization: Bearer <supabase_jwt>
```

The JWT identifies the single admin user. See [Authentication Spec](../auth/authentication.md) for details.

## Content Negotiation

HogCaster serves both full HTML pages and HTMX partial responses from the same routes. The `HX-Request` header determines the response format.

### Request Detection

```typescript
function isHtmxRequest(req: Request): boolean {
  return req.headers.get('HX-Request') === 'true';
}
```

### Response Behavior

| `HX-Request` Header | Response Type | Content-Type |
|---------------------|---------------|--------------|
| Not present | Full HTML page (layout + content) | `text/html` |
| `true` | HTML partial (content fragment only) | `text/html` |

### JSON API Endpoints

Endpoints under `/api/*` always return JSON regardless of headers:

| Path prefix | Response | Content-Type |
|-------------|----------|--------------|
| `/api/*` | JSON | `application/json` |
| All other paths | HTML (full or partial) | `text/html` |

### Implementation Pattern

```typescript
// In a route handler
async function handleBroadcasts(req: Request): Promise<Response> {
  const broadcasts = await db.broadcasts.list();

  if (isHtmxRequest(req)) {
    // Return just the content fragment
    return new Response(renderBroadcastsTable(broadcasts), {
      headers: { 'Content-Type': 'text/html' },
    });
  }

  // Return full page with layout
  return new Response(renderFullPage(renderBroadcastsTable(broadcasts)), {
    headers: { 'Content-Type': 'text/html' },
  });
}
```

### HTMX Response Headers

Use HTMX response headers for client-side behavior:

| Header | Purpose | Example |
|--------|---------|---------|
| `HX-Redirect` | Redirect after action | `HX-Redirect: /broadcasts/123` |
| `HX-Trigger` | Fire client-side event | `HX-Trigger: showToast` |
| `HX-Retarget` | Change swap target | `HX-Retarget: #error-container` |
| `HX-Reswap` | Change swap strategy | `HX-Reswap: innerHTML` |

### HTMX Error Responses

When an HTMX request results in an error, the server must return an HTML fragment (not JSON) that HTMX can swap into the page. This ensures errors are visible to the user without JavaScript error handling.

#### Error Response Patterns by Status

| Status | Strategy | Headers | Response Body |
|--------|----------|---------|---------------|
| 422 (Validation) | Swap error into form | `HX-Retarget: #form-errors`, `HX-Reswap: innerHTML` | HTML fragment with field-level errors |
| 404 (Not Found) | Swap error page partial | — | Error page HTML partial |
| 500 (Server Error) | Swap generic error | `HX-Retarget: #error-container`, `HX-Reswap: innerHTML` | Generic error fragment |
| 401 (Unauthorized) | Redirect to login | `HX-Redirect: /login` | Empty body |
| 429 (Rate Limited) | Toast notification | `HX-Trigger: {"showToast": {"message": "Too many requests", "type": "error"}}` | Empty body |

#### Validation Error Fragment (422)

```typescript
function renderValidationErrors(errors: Array<{ field: string; message: string }>): string {
  return `
    <div class="error-summary" role="alert">
      <ul>
        ${errors.map(e => `<li><strong>${escapeHtml(e.field)}</strong>: ${escapeHtml(e.message)}</li>`).join('')}
      </ul>
    </div>
  `;
}

// In route handler
if (!validation.ok) {
  return new Response(renderValidationErrors(validation.errors), {
    status: 422,
    headers: {
      'Content-Type': 'text/html',
      'HX-Retarget': '#form-errors',
      'HX-Reswap': 'innerHTML',
    },
  });
}
```

#### Generic Error Fragment (500)

```typescript
function renderGenericError(): string {
  return `
    <div class="error-message" role="alert">
      <p>Something went wrong. Please try again.</p>
    </div>
  `;
}
```

#### Toast Pattern via HX-Trigger

For non-blocking errors (rate limiting, transient failures), use `HX-Trigger` to fire a client-side event that a toast component can listen to:

```typescript
return new Response('', {
  status: 429,
  headers: {
    'HX-Trigger': JSON.stringify({
      showToast: { message: 'Too many requests. Try again in 30 seconds.', type: 'error' },
    }),
  },
});
```

The client-side toast listener (included in the base layout):

```html
<body hx-on::showToast="showToast(event.detail)">
```

#### Summary: JSON API vs HTMX Error Routing

```typescript
function handleError(req: Request, status: number, error: ApiError): Response {
  if (req.url.startsWith('/api/')) {
    // JSON API endpoint — always return JSON errors
    return Response.json({ error }, { status });
  }

  if (isHtmxRequest(req)) {
    // HTMX request — return HTML error fragment
    return new Response(renderErrorFragment(status, error), {
      status,
      headers: errorHeaders(status),
    });
  }

  // Full page request — return full error page
  return new Response(renderFullErrorPage(status, error), {
    status,
    headers: { 'Content-Type': 'text/html' },
  });
}
```

### Async Operations (202 Accepted)

For long-running operations like broadcast sends, return 202 immediately:

```typescript
// POST /broadcasts/:id/send
async function handleSendBroadcast(req: Request, ctx: RequestContext) {
  const { id: broadcastId } = ctx.params;
  await inngest.send({
    id: `broadcast-send-${broadcastId}`,  // 24h event dedup
    name: 'broadcast/send',
    data: { broadcastId },
  });

  if (isHtmxRequest(req)) {
    // Swap in a progress component that polls for updates
    return new Response(renderSendProgress(broadcastId), {
      status: 202,
      headers: { 'Content-Type': 'text/html' },
    });
  }

  return Response.json({ data: { status: 'sending', broadcastId } }, { status: 202 });
}
```

## Request Validation

All request bodies are validated with **Zod** schemas. Invalid requests return a `422 Unprocessable Entity` with structured error details.

```typescript
import { z } from 'zod';

const createBroadcastSchema = z.object({
  name: z.string().min(1).max(255),
  cohortId: z.string().min(1),
  subject: z.string().min(1).max(255),
  bodyMarkdown: z.string().min(1),
  bodyText: z.string().optional(),
  fromEmail: z.string().email(),
  fromName: z.string().max(255).optional(),
  replyTo: z.string().email().optional(),
  scheduledFor: z.string().datetime().optional(),
});
```

## Error Response Format

All errors follow a consistent structure:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Human-readable description of the error",
    "details": [
      {
        "field": "subject",
        "message": "String must contain at least 1 character(s)"
      }
    ]
  }
}
```

### Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `error.code` | string | Yes | Machine-readable error code (UPPER_SNAKE_CASE) |
| `error.message` | string | Yes | Human-readable message suitable for display |
| `error.details` | array | No | Per-field validation errors or additional context |

### Error Codes by HTTP Status

| Status | Code | When |
|--------|------|------|
| 400 | `BAD_REQUEST` | Malformed JSON, missing required headers |
| 401 | `UNAUTHORIZED` | Missing or invalid Bearer token |
| 403 | `FORBIDDEN` | Valid token but action not allowed (e.g., signup after first user) |
| 404 | `NOT_FOUND` | Resource does not exist |
| 409 | `CONFLICT` | Resource already exists (e.g., duplicate connection) |
| 422 | `VALIDATION_ERROR` | Request body fails Zod validation |
| 429 | `RATE_LIMITED` | Too many requests |
| 500 | `INTERNAL_ERROR` | Unexpected server error |

### Error Code Constants

```typescript
export const ErrorCodes = {
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
```

## Pagination

List endpoints return paginated results using offset-based pagination:

```json
{
  "data": [
    { "id": "bc_1", "name": "Newsletter" },
    { "id": "bc_2", "name": "Announcement" }
  ],
  "pagination": {
    "total": 47,
    "limit": 20,
    "offset": 0,
    "hasMore": true
  }
}
```

### Query Parameters

| Parameter | Type | Default | Max | Description |
|-----------|------|---------|-----|-------------|
| `limit` | integer | 20 | 100 | Number of items per page |
| `offset` | integer | 0 | — | Number of items to skip |

### Implementation

```typescript
function paginate<T>(items: T[], total: number, limit: number, offset: number) {
  return {
    data: items,
    pagination: {
      total,
      limit,
      offset,
      hasMore: offset + items.length < total,
    },
  };
}
```

## Filtering

Simple query parameter-based filtering for list endpoints.

### Equality Filtering

```
GET /api/broadcasts?status=draft
```

Single-value equality filter on a field. The server applies `WHERE status = 'draft'`.

### Multi-Value Filtering

```
GET /api/broadcasts?status=draft,sent
```

Comma-separated values are treated as OR: `WHERE status IN ('draft', 'sent')`.

### Search

```
GET /api/broadcasts?search=welcome
```

The `search` parameter is a free-text query. The server decides which fields to search (e.g., `name` and `subject` for broadcasts). No nested filter syntax in v1.0.

## Sorting

```
GET /api/broadcasts?sort=created_at&order=desc
```

| Parameter | Values | Default |
|-----------|--------|---------|
| `sort` | Any valid column name for the resource | Varies by endpoint (typically `created_at`) |
| `order` | `asc`, `desc` | `desc` |

Single-field sorting only in v1.0. Multi-field sorting deferred to v1.1.

## Rate Limiting

App-level rate limiting using a token bucket algorithm. Single-tenant, so limits are global.

### Limits

| Scope | Limit | Window |
|-------|-------|--------|
| API requests (global) | 100 requests | per minute |
| Broadcast sends (global) | 5 sends | per hour |
| Webhook receiver (global) | 1000 requests | per minute |

### Response Headers

All responses include rate limit headers:

```
X-RateLimit-Limit: 100
X-RateLimit-Remaining: 87
X-RateLimit-Reset: 1706968800
```

### 429 Response

When rate limited, the response includes:

```
HTTP/1.1 429 Too Many Requests
Retry-After: 30

{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Try again in 30 seconds."
  }
}
```

### Resend API Rate Limiting

HogCaster must respect Resend's rate limits when sending emails:

| Resend Limit | Value | Handling |
|-------------|-------|---------|
| Batch API requests | 2 requests/second (default) | Inngest throttle: `{ limit: 2, period: "1s" }` |
| Emails per batch | 100 max | Chunk recipients into batches of 100 |
| Daily send limit | Varies by plan | Track via response headers; alert when approaching |

### Inngest Throttle Configuration

```typescript
// send-batch function rate limiting
inngest.createFunction({
  id: 'send-batch',
  throttle: {
    limit: 2,
    period: '1s',
    key: 'event.data.broadcastId', // Per-broadcast throttling
  },
});
```

### Request Size Limits

| Limit | Value | Enforcement |
|-------|-------|------------|
| Max request body | 10MB | Bun.serve body size limit |
| Max email HTML size | 500KB | Zod validation on `bodyMarkdown` |
| Max subject length | 255 chars | Zod `.max(255)` |
| Max recipients per batch | 100 | Chunking in broadcast-manager |

### Implementation

Rate limiting state is stored in-memory. For a single-tenant Bun server, in-memory counters are sufficient since there is only one process.

## Timestamps

All timestamps in JSON responses use ISO 8601 format with UTC timezone:

```json
{
  "createdAt": "2026-02-04T12:00:00.000Z",
  "sentAt": "2026-02-04T14:30:00.000Z"
}
```

Field naming uses camelCase (`createdAt`, `updatedAt`, `sentAt`). Database columns use snake_case (`created_at`, `updated_at`, `sent_at`).

## CORS Policy

```typescript
const corsConfig = {
  origin: [
    process.env.APP_URL,                // Production UI URL
    'http://localhost:3000',             // Local dev
  ],
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'HX-Request', 'HX-Trigger', 'HX-Target', 'X-CSRF-Token'],
  credentials: true,
  maxAge: 86400, // 24 hours preflight cache
};
```

## CSRF Protection

HogCaster uses a double-submit cookie pattern to protect against Cross-Site Request Forgery attacks.

### Token Delivery

The server sets a `csrf_token` cookie on authenticated responses:

```
Set-Cookie: csrf_token=<random-uuid>; SameSite=Lax; Secure; Path=/
```

The cookie is **not** `HttpOnly` — JavaScript must be able to read it for the double-submit pattern.

### Required Header

All state-changing requests (POST, PATCH, DELETE) must include the `X-CSRF-Token` header with a value matching the `csrf_token` cookie:

```
X-CSRF-Token: <value-from-csrf_token-cookie>
```

### HTMX Integration

Configure HTMX to send the token automatically on all requests via `hx-headers` on `<body>`:

```html
<body hx-headers='{"X-CSRF-Token": "${csrfToken}"}'>
```

The `csrfToken` value is read from the `csrf_token` cookie at page render time and injected into the template.

### Validation

Server middleware validates the token on every non-exempt state-changing request:

1. Read `csrf_token` from the request cookies
2. Read `X-CSRF-Token` from the request headers
3. If either is missing or they don't match, return `403 FORBIDDEN`:

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Invalid or missing CSRF token"
  }
}
```

### Exempt Endpoints

| Route | Reason |
|-------|--------|
| `/api/webhooks/resend` | Authenticated via HMAC signature, not cookies |
| `/unsubscribe/*` | Public endpoint, no cookie auth |
| All `GET` / `OPTIONS` requests | Safe methods — no state changes |

See [Security Spec](../auth/security.md#csrf-protection) for threat model and design rationale.

## Response Format

### Success (Single Resource)

```json
{
  "data": {
    "id": "bc_123",
    "name": "Newsletter",
    "status": "draft"
  }
}
```

### Success (Action)

```json
{
  "data": {
    "status": "sending",
    "broadcastId": "bc_123"
  }
}
```

### Success (Delete)

```
HTTP/1.1 204 No Content
```

## Content Type

- JSON API requests: `application/json`
- JSON API responses: `application/json`
- HTML page/partial responses: `text/html`
- Webhook endpoint: receives `application/json` but reads raw body for signature verification
- Form submissions (HTMX): `application/x-www-form-urlencoded`

## Resend API Rate Limiting (Cross-Reference)

The rate limits defined in this document (e.g., 100 API requests/min) apply to HogCaster's own API endpoints. **Resend API rate limiting** (2 req/sec for batch sends) is handled separately by Inngest's `throttle` configuration on the `send-batch` function. See [Inngest Functions Spec](../modules/inngest-functions.md#rate-limiting-configuration) for details.

## See Also

- [Authentication Spec](../auth/authentication.md) — JWT and session details
- [API Endpoints Spec](./endpoints.md) — complete endpoint reference
- [Security Spec](../auth/security.md) — input sanitization, XSS prevention
- [Pages and Flows Spec](../ui/pages-and-flows.md) — HTMX interaction patterns
- [Inngest Functions Spec](../modules/inngest-functions.md) — Resend API rate limiting via Inngest throttle

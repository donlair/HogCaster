# Authentication Spec

## Overview

HogCaster uses **Supabase Auth** as its authentication provider. This is a **single-tenant, single-admin** application. The first user to sign up owns the instance.

## Auth Provider: Supabase Auth

Supabase Auth was chosen because:
- Already in the stack (Supabase is our database)
- Provides JWT sessions out of the box
- Eliminates an external auth dependency (Clerk, Auth0)

## Auth Model

- **Single admin user** — the first person to sign up owns the instance
- No organizations table, no roles, no team management
- All `/api/*` routes require a valid Supabase session
- `/api/webhooks/resend` authenticated via webhook signature (not session). See [`specs/auth/security.md`](./security.md) (lines 56-98) for the full HMAC-SHA256 verification algorithm and [`specs/modules/webhook-processor.md`](../modules/webhook-processor.md) for the processing pipeline.
- `/unsubscribe/*` routes are public (no auth)

## Session Management

### Token Lifecycle

| Token | TTL | Storage | Refresh |
|-------|-----|---------|---------|
| JWT access token | 1 hour | Memory (UI) / `Authorization` header (API) | Automatic via refresh token |
| Refresh token | 7 days | HttpOnly cookie | Supabase SDK rotates on use |

### Silent Refresh (UI)

The Supabase JS SDK handles token refresh automatically via `onAuthStateChange`. On page load:

1. SDK checks for existing session cookie
2. If access token is expired but refresh token is valid, SDK silently refreshes
3. `onAuthStateChange('TOKEN_REFRESHED', session)` fires with new tokens
4. No user interaction required

```typescript
// In app initialization
supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') {
    window.location.href = '/login';
  }
  // TOKEN_REFRESHED is handled automatically by the SDK
});
```

### API Requests (Bearer Token)

```
Authorization: Bearer <supabase_jwt>
```

- Supabase Auth issues JWTs on login
- JWTs contain `sub` (auth user ID) and `email`

### UI Requests (Cookie)

- Supabase Auth SDK manages session cookies automatically
- HttpOnly, Secure, SameSite=Lax cookies
- Refresh tokens handled by Supabase SDK
- HTMX requests include cookies automatically (`credentials: 'include'` is implicit for same-origin)

## Auth Middleware

Every authenticated API request verifies the Supabase session. The middleware supports **dual-mode authentication**: Bearer token (for API clients) with cookie fallback (for HTMX/browser requests).

```typescript
async function authMiddleware(req: Request, ctx: RequestContext, next: () => Promise<Response>): Promise<Response> {
  // Mode 1: Check Authorization header first (API clients)
  const bearerToken = req.headers.get('authorization')?.replace('Bearer ', '');

  if (bearerToken) {
    const { data: { user }, error } = await supabase.auth.getUser(bearerToken);
    if (error || !user) {
      return Response.json(
        { error: { code: 'UNAUTHORIZED', message: 'Invalid token' } },
        { status: 401 }
      );
    }
    ctx.auth = { userId: user.id, email: user.email! };
    return next();
  }

  // Mode 2: Fall back to Supabase session cookie (HTMX/browser requests)
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session?.user) {
    // For HTMX requests, return HX-Redirect to login
    if (req.headers.get('hx-request')) {
      return new Response('', {
        status: 200,
        headers: { 'HX-Redirect': '/login' },
      });
    }
    return Response.json(
      { error: { code: 'UNAUTHORIZED', message: 'Not authenticated' } },
      { status: 401 }
    );
  }

  ctx.auth = { userId: session.user.id, email: session.user.email! };
  return next();
}
```

### Bun-Specific Cookie Parsing

Bun does not include a built-in cookie parser. Use a lightweight helper:

```typescript
// src/lib/cookies.ts
export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get('cookie') || '';
  return Object.fromEntries(
    header.split(';').map(pair => {
      const [key, ...vals] = pair.trim().split('=');
      return [key, vals.join('=')];
    }).filter(([key]) => key)
  );
}

// Extract JWT from Supabase session cookie
export function extractSessionToken(req: Request): string | undefined {
  const cookies = parseCookies(req);
  // Supabase stores session in 'sb-<project-ref>-auth-token' cookie
  const authCookie = Object.entries(cookies).find(([key]) =>
    key.startsWith('sb-') && key.endsWith('-auth-token')
  );
  if (!authCookie) return undefined;

  try {
    const parsed = JSON.parse(decodeURIComponent(authCookie[1]));
    return parsed.access_token;
  } catch {
    return undefined;
  }
}
```

### Route Protection Pattern

Wrap route handlers with an auth guard for Bun's pattern-matching router:

```typescript
// src/lib/auth-guard.ts
type Handler = (req: Request & { auth: AuthContext }) => Promise<Response>;

export function requireAuth(handler: Handler): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    const authResult = await authMiddleware(req);
    if (authResult) return authResult; // Returns 401 or redirect
    return handler(req as Request & { auth: AuthContext });
  };
}

// Usage in router
router.get('/api/broadcasts', requireAuth(broadcastHandlers.list));
router.post('/api/broadcasts', requireAuth(broadcastHandlers.create));
```

## Authentication Flows

### First Signup (Instance Owner)

1. User signs up via Supabase Auth (email + password)
2. Supabase creates `auth.users` record
3. This user is now the admin — the only user of this instance
4. No organization or users table records needed

**Email verification timing:** Supabase Auth sends a verification email on signup by default. For HogCaster's single-admin model, the admin can use the application immediately after signup — email verification is not required before the admin claim. If Supabase's "Confirm email" setting is enabled, the admin must verify before subsequent logins, but the initial session from signup is active immediately.

### Login

1. User authenticates via Supabase Auth
2. JWT issued
3. Client stores session (cookie for UI, token for API)

### Logout

**Endpoint:** `POST /api/auth/logout`

```typescript
async function handleLogout(req: Request): Promise<Response> {
  const { error } = await supabase.auth.signOut();
  if (error) {
    return Response.json(
      { error: { code: 'LOGOUT_FAILED', message: error.message } },
      { status: 500 }
    );
  }

  // For HTMX requests, redirect to login
  if (req.headers.get('hx-request')) {
    return new Response('', {
      status: 200,
      headers: { 'HX-Redirect': '/login' },
    });
  }

  return Response.json({ ok: true }, { status: 200 });
}
```

- Calls `supabase.auth.signOut()` which invalidates the session and clears cookies
- Returns 200 on success
- HTMX requests get an `HX-Redirect` to `/login`

### Password Reset

Handled entirely by Supabase Auth — no custom implementation needed.

### Preventing Additional Signups

After the first user signs up, further signups must be blocked. The check uses a **database constraint** to prevent race conditions:

**Primary defense — database constraint:**

```sql
-- Single-row admin table: only one row can ever exist
CREATE TABLE admin_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  admin_user_id uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- The CHECK constraint ensures only one row (id=true) can exist
```

**Signup handler with atomic insert:**

```typescript
async function handleSignup(email: string, password: string) {
  // Create the Supabase auth user
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) throw error;

  // Atomically claim admin — INSERT fails if row already exists
  const { error: claimError } = await db
    .from('admin_config')
    .insert({ admin_user_id: data.user!.id });

  if (claimError) {
    // Another user already claimed admin — clean up the auth user
    await supabase.auth.admin.deleteUser(data.user!.id);
    return Response.json(
      { error: { code: 'FORBIDDEN', message: 'This instance already has an admin.' } },
      { status: 403 }
    );
  }

  return Response.json({ data: { user: data.user, session: data.session } }, { status: 201 });
}
```

This eliminates the TOCTOU race condition of the previous check-then-insert pattern.

### Signup Endpoint Schema

```
POST /api/auth/signup
Request: { email: string, password: string, name?: string }
Response 201: { user: { id, email }, session: { access_token, refresh_token } }
Response 403: { error: { code: "ADMIN_EXISTS", message: "This instance already has an admin" } }
Response 422: { error: { code: "VALIDATION_ERROR", message: "..." } }

On success: redirect to /setup (first-time admin flow)
Service role key required for cleanup on admin claim failure.
```

## CORS Policy

CORS is configured to restrict access to the application's own origin:

```typescript
const corsHeaders = {
  'Access-Control-Allow-Origin': process.env.APP_URL, // e.g. https://hogcaster.app
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': [
    'Content-Type',
    'Authorization',
    'HX-Request',
    'HX-Trigger',
    'HX-Target',
    'HX-Current-URL',
  ].join(', '),
  'Access-Control-Allow-Credentials': 'true', // Required for cookie-based auth
  'Access-Control-Max-Age': '86400', // 24h preflight cache
};
```

| Setting | Value | Rationale |
|---------|-------|-----------|
| `Allow-Origin` | `APP_URL` only | Single-tenant; no cross-origin access needed |
| `Allow-Credentials` | `true` | Cookies must be sent with HTMX requests |
| `Allow-Headers` | Includes `HX-*` headers | HTMX sends custom headers for partial page updates |

The webhook endpoint (`/api/webhooks/resend`) does not need CORS headers since it receives server-to-server requests from Resend.

## Unauthenticated Endpoints

| Route | Purpose |
|-------|---------|
| `POST /api/auth/signup` | First-time registration (blocked after first user) |
| `POST /api/auth/login` | Login |
| `POST /api/auth/reset-password` | Password reset |
| `GET /unsubscribe/{sendId}` | Unsubscribe page |
| `POST /unsubscribe/{sendId}` | Confirm unsubscribe |
| `POST /api/webhooks/resend` | Resend webhook receiver (verified by signature) |

### Authenticated Endpoints (Auth-Specific)

| Route | Purpose |
|-------|---------|
| `POST /api/auth/logout` | End session, clear cookies, redirect to login |

## Testing

### Auth Mocking

```typescript
function createAuthContext(overrides?: Partial<AuthContext>): AuthContext {
  return {
    userId: 'test-user-id',
    email: 'admin@example.com',
    ...overrides,
  };
}
```

## See Also

- [ADR-002: Single-Tenant](../adr/002-multi-tenancy.md) — deployment model
- [Security Spec](./security.md) — encryption, OWASP, CAN-SPAM
- [Data Schema Spec](../data/schema.md) — table definitions
- [API Conventions Spec](../api/conventions.md) — auth header format

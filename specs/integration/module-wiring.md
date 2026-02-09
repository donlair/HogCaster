# Integration Spec: Module Wiring

## Overview

This spec documents how HogCaster's modules connect at runtime: how HTTP requests are routed to module code, how modules call each other, and how data flows through the system end-to-end.

**Key principle:** Modules communicate via their public interfaces (see individual module specs). This document specifies _where_ those interfaces are called, not _how_ they work internally.

## Bun.serve Routing

### Entry Point

All HTTP requests enter through `Bun.serve` and are dispatched by a central router:

```typescript
// src/index.ts (local dev)
Bun.serve({
  port: process.env.PORT || 3000,
  fetch(req) {
    return router.handle(req);
  },
});

// api/index.ts (Vercel serverless)
export default {
  fetch(req: Request) {
    return router.handle(req);
  },
};
```

### Route → Module Dispatch

The router maps HTTP paths to handler functions. Each handler is a thin adapter that:
1. Parses input (query params, body, headers)
2. Calls one or more modules
3. Formats the response

```typescript
// src/routes/index.ts
import { createRouter } from '@/lib/router';

const router = createRouter();

// Auth (no middleware)
router.post('/api/auth/signup', authHandlers.signup);
router.post('/api/auth/login', authHandlers.login);
router.post('/api/auth/logout', authHandlers.logout);
router.post('/api/auth/reset-password', authHandlers.resetPassword);

// Webhooks (signature verification, no session auth)
router.post('/api/webhooks/resend', webhookHandlers.resend);

// Inngest serve handler
router.post('/api/inngest', inngestHandler);
router.put('/api/inngest', inngestHandler);

// Unsubscribe (public, no auth)
router.get('/unsubscribe/:sendId', unsubscribeHandlers.show);
router.post('/unsubscribe/:sendId', unsubscribeHandlers.confirm);

// Health
router.get('/api/health', healthHandler);

// --- All routes below require auth middleware ---

// Connections
router.get('/api/connections', connectionHandlers.status);
router.post('/api/connections/posthog', connectionHandlers.savePosthog);
router.delete('/api/connections/posthog', connectionHandlers.removePosthog);
router.post('/api/connections/resend', connectionHandlers.saveResend);
router.delete('/api/connections/resend', connectionHandlers.removeResend);

// Broadcasts
router.get('/api/broadcasts', broadcastHandlers.list);
router.post('/api/broadcasts', broadcastHandlers.create);
router.get('/api/broadcasts/:id', broadcastHandlers.get);
router.patch('/api/broadcasts/:id', broadcastHandlers.update);
router.delete('/api/broadcasts/:id', broadcastHandlers.delete);
router.post('/api/broadcasts/:id/send', broadcastHandlers.send);
router.get('/api/broadcasts/:id/stats', broadcastHandlers.stats);
router.get('/api/broadcasts/:id/preview', broadcastHandlers.preview);

// Cohorts
router.get('/api/cohorts', cohortHandlers.list);
router.get('/api/cohorts/:id/count', cohortHandlers.count);

// Subscriptions
router.get('/api/subscriptions', subscriptionHandlers.list);
router.patch('/api/subscriptions/:id', subscriptionHandlers.update);
```

### Middleware Stack

Middleware is applied in order per request:

```
Request
  → CORS headers
  → CSRF validation (POST/PATCH/DELETE, exempt: webhooks, unsubscribe, auth)
  → Auth middleware (Bearer token or session cookie)
  → Route handler
  → Response
```

## Module Initialization

Modules are created once at startup and shared across requests via dependency injection:

```typescript
// src/lib/modules.ts
import { createPostHogClient } from '@/modules/posthog-client';
import { createResendClient } from '@/modules/resend-client';
import { createBroadcastManager } from '@/modules/broadcast-manager';
import { createSubscriptionManager } from '@/modules/subscription-manager';
import { createWebhookProcessor } from '@/modules/webhook-processor';
import { createEmailRenderer } from '@/modules/email-renderer';

// These are initialized lazily — connections may not exist yet
export async function initializeModules(db: Database) {
  const subscriptions = createSubscriptionManager({ db });

  // PostHog and Resend clients are created on-demand
  // because their API keys are stored in the database
  async function getPostHogClient(): Promise<PostHogClient> {
    const config = await db.posthogConnections.get();
    if (!config) throw new Error('PostHog not connected');
    const apiKey = await getDecryptedSecret(config.api_key);
    const projectApiKey = await getDecryptedSecret(config.project_api_key);
    return createPostHogClient({
      apiKey,
      projectApiKey,
      host: config.instance_url,
      projectId: config.project_id,
    });
  }

  async function getResendClient(): Promise<ResendClient> {
    const config = await db.resendConnections.get();
    if (!config) throw new Error('Resend not connected');
    const apiKey = await getDecryptedSecret(config.api_key);
    return createResendClient({ apiKey });
  }

  return {
    subscriptions,
    getPostHogClient,
    getResendClient,
    webhookProcessor: createWebhookProcessor({
      webhookSecret: process.env.RESEND_WEBHOOK_SECRET!,
    }),
  };
}
```

## Bootstrap Path: Unconfigured Services

When a user first deploys HogCaster and signs up, PostHog and Resend are **not yet configured**. The application must handle this gracefully across all routes.

### The Problem

The `getPostHogClient()` and `getResendClient()` factory functions (shown above) throw when the corresponding connection does not exist in the database:

```typescript
async function getPostHogClient(): Promise<PostHogClient> {
  const config = await db.posthogConnections.get();
  if (!config) throw new Error('PostHog not connected');
  // ...
}
```

Routes that depend on these services must handle the "not connected" state rather than letting the error propagate as a 500.

### Route Availability by Connection State

**Routes that work without PostHog (no external service needed):**

| Route | Notes |
|-------|-------|
| `GET/POST/PATCH/DELETE /api/broadcasts` | Broadcasts CRUD operates on local database only |
| `GET /api/subscriptions` | Reads from local subscription table |
| `PATCH /api/subscriptions/:id` | Updates local subscription status |
| `GET/POST/DELETE /api/connections/*` | Settings pages for managing connections |
| `POST /api/auth/*` | Authentication is Supabase-based, no PostHog dependency |
| `GET /api/health` | Health check |

**Routes that require PostHog:**

| Route | Why |
|-------|-----|
| `GET /api/cohorts` | Fetches cohort list from PostHog API |
| `GET /api/cohorts/:id/count` | Queries PostHog for cohort member count |
| `POST /api/broadcasts/:id/send` | Inngest function fetches cohort members from PostHog |
| `GET /api/broadcasts/:id/preview` | Needs cohort member data to render personalized preview |

**Routes that require Resend:**

| Route | Why |
|-------|-----|
| `POST /api/broadcasts/:id/send` | Inngest `send-batch` function calls `resend.sendBatch()` |

Note: Resend is only required at the Inngest function level during actual email delivery, not at the HTTP handler level.

### UI Behavior for Unconfigured Services

The `/setup` wizard guides users to configure PostHog and Resend connections before they can use dependent features. For routes that require an unconfigured service, the UI shows a prompt instead of the normal content:

```
"Connect PostHog to use this feature" → [Go to Settings](/settings)
```

Route handlers detect the missing connection by catching the "not connected" error from `getPostHogClient()` / `getResendClient()` and returning a structured response that the UI renders as the connection prompt, rather than a generic error.

## Webhook Processing: Full Dispatch Chain

When a Resend webhook arrives at `POST /api/webhooks/resend`:

```
HTTP POST /api/webhooks/resend
  │
  ├─ 1. webhookProcessor.verifySignature(rawBody, headers, secret)
  │     → Reject 401 if invalid
  │
  ├─ 2. webhookProcessor.parseWebhookPayload(rawBody)
  │     → Reject 400 if malformed
  │
  ├─ 3. Check deduplication: db.webhookEvents.findByEventId(svixId)
  │     → Return 200 if duplicate
  │
  ├─ 4. BEGIN TRANSACTION
  │     ├─ Insert into hogcaster_webhook_events (dedup record)
  │     ├─ Update hogcaster_broadcast_sends (status + timestamp)
  │     ├─ Update broadcasts stats (hogcaster_increment_broadcast_stats)
  │     ├─ Update subscription status (if bounce/complaint)
  │     └─ COMMIT
  │
  ├─ 5. Return 200 to Resend (synchronous work done)
  │
  └─ 6. ASYNC (fire-and-forget, after response):
        eventForwarder.transform(webhookEvent) → posthog.capture()
```

### Handler Code

```typescript
// src/routes/handlers/webhooks.ts
async function handleResendWebhook(req: Request, ctx: RequestContext): Promise<Response> {
  const rawBody = await req.text();

  // 1. Verify signature (Svix HMAC-SHA256 verification:
  //    signed content = `${svixId}.${svixTimestamp}.${body}`,
  //    secret = strip `whsec_` prefix + base64-decode,
  //    timing-safe compare. Prefer `svix` library or `resend.webhooks.verify()`.)
  const verifyResult = webhookProcessor.verifyOnly({
    headers: Object.fromEntries(req.headers),
    body: rawBody,
  });
  if (!verifyResult.ok) {
    return Response.json({ error: verifyResult.error.message }, { status: 401 });
  }

  // 2. Parse payload
  const parseResult = webhookProcessor.parseWebhookPayload(rawBody);
  if (!parseResult.ok) {
    return Response.json({ error: parseResult.error.message }, { status: 400 });
  }
  const event = parseResult.value;

  // 3. Deduplication check
  const existing = await db.webhookEvents.findByEventId(event.id);
  if (existing) {
    return Response.json({ status: 'duplicate' }, { status: 200 });
  }

  // 4. Atomic database updates (transaction)
  await db.transaction(async (tx) => {
    // Record webhook event for dedup
    await tx.webhookEvents.insert({ event_id: event.id, event_type: event.type });

    // Look up broadcast_send by Resend email ID
    const send = await tx.broadcastSends.findByResendEmailId(event.data.emailId);
    if (send) {
      // Update send status and timestamp
      await tx.broadcastSends.updateStatus(send.id, event.type, event.createdAt);

      // Increment broadcast aggregate stats
      await tx.query('SELECT hogcaster_increment_broadcast_stats($1, ...)', [send.broadcast_id, ...]);
    }

    // Handle bounce/complaint → subscription update
    if (event.type === 'email.bounced') {
      const email = event.data.to[0];
      await subscriptions.processDeliveryEvent(email, 'hard_bounce');
    }
    if (event.type === 'email.complained') {
      const email = event.data.to[0];
      await subscriptions.processDeliveryEvent(email, 'complaint');
    }
    // email.failed does not affect subscription status
  });

  // 5. Return 200 immediately
  const response = Response.json({ status: 'processed' }, { status: 200 });

  // 6. Async PostHog forwarding (fire-and-forget)
  const transformResult = eventForwarder.transformWebhookEvent(event);
  if (transformResult.ok) {
    posthog.capture(transformResult.value.event).catch((err) => {
      logger.error('PostHog capture failed', { error: err.message, emailId: event.data.emailId });
    });
  }

  return response;
}
```

## Broadcast Send: Full Dispatch Chain

When the admin sends a broadcast via `POST /api/broadcasts/:id/send`:

```
HTTP POST /api/broadcasts/:id/send
  │
  ├─ 1. broadcastManager.sendNow(broadcastId)
  │     ├─ Validate state is 'draft'
  │     ├─ Update status to 'sending'
  │     └─ Trigger Inngest event: broadcast/send
  │
  ├─ 2. Return 202 Accepted to client
  │
  └─ 3. INNGEST (async):
        │
        ├─ send-broadcast function:
        │   ├─ posthog.getAllCohortMembers(cohortId)
        │   ├─ subscriptions.filterSubscribed(members)
        │   ├─ subscriptions.ensureSubscription() for each new recipient
        │   ├─ Update broadcasts.total_recipients
        │   ├─ Chunk recipients into batches of 100
        │   └─ Fan-out: emit broadcast/send-batch events
        │       (step.sendEvent limit: 5,000 events/call, 512KB payload.
        │        With batch size 100, one call covers ≤500K recipients.
        │        Larger cohorts use chunked step.sendEvent calls.
        │        See inngest-functions.md "Fan-out Limits".)
        │
        └─ send-batch function (per batch):
            ├─ renderer.markdownToHtml(bodyMarkdown) — once per batch
            ├─ For each recipient:
            │   ├─ renderer.renderTemplate(html, person.properties)
            │   └─ Build email with tags (see Tag Injection below)
            ├─ resend.sendBatch({ emails })
            ├─ Record broadcast_sends with resend_email_id
            ├─ Update broadcast stats (increment sent count)
            └─ On last batch: update broadcast status to 'sent'
```

### Broadcast Cancellation (v1.1)

In v1.1, admins can cancel a broadcast mid-send. The cancellation flow uses Inngest's `cancelOn` config to stop pending `send-batch` functions:

```
HTTP DELETE /api/broadcasts/:id  (or POST /api/broadcasts/:id/cancel)
  │
  ├─ 1. broadcastManager.cancel(broadcastId)
  │     ├─ Validate broadcast status is 'sending'
  │     ├─ Update status to 'cancelled'
  │     └─ Emit Inngest event: broadcast/cancelled
  │
  └─ 2. INNGEST (async):
        │
        └─ send-batch functions with matching broadcastId:
            ├─ Queued/sleeping runs: cancelled immediately by Inngest
            ├─ Currently executing a step: step completes, then cancelled
            └─ Already completed runs: unaffected
```

**Completion tracking interaction:** Cancelled `send-batch` runs do not execute their `check-broadcast-completion` step. The broadcast is marked `cancelled` by the API handler (step 1), not by the Inngest completion counter. Any `send-batch` runs that complete before the cancellation event arrives will have already incremented `batches_completed` — this is fine because the broadcast status is set to `cancelled` regardless.

**Event schema:**

```typescript
interface BroadcastCancelledEvent {
  name: 'broadcast/cancelled';
  data: {
    broadcastId: string;
  };
}
```

See [Inngest Functions Spec — Cancellation](../modules/inngest-functions.md#cancellation-with-cancelon) for `cancelOn` config details.

## Tag Injection

When the broadcast-manager sends emails via Resend's batch API, it **must** set these tags on every email:

```typescript
// In send-batch Inngest function
const emails = recipients.map(r => ({
  from: { email: broadcast.fromEmail, name: broadcast.fromName },
  to: r.email,
  subject: renderedSubject,
  html: renderedHtml,
  text: renderedText,
  tags: [
    { name: 'broadcast_id', value: broadcast.id },
    { name: 'distinct_id', value: r.posthogDistinctId },
    { name: 'cohort_id', value: broadcast.cohortId },
  ],
  headers: {
    'List-Unsubscribe': `<${APP_URL}/unsubscribe/${sendId}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    // X-Entity-Ref-ID prevents Gmail from threading unrelated broadcast emails
    'X-Entity-Ref-ID': `${broadcast.id}-${r.posthogDistinctId}`,
  },
}));

// Batch request includes Idempotency-Key for API-level dedup
await resend.sendBatch({
  emails,
  idempotencyKey: `${broadcast.id}-batch-${batchIndex}`,
});
```

**Why these tags matter:**
- `broadcast_id` — Links webhook events back to the broadcast for stats aggregation
- `distinct_id` — Links webhook events to PostHog persons for event forwarding
- `cohort_id` — Included in PostHog events for cohort-level analytics

**Batch Support:** Tag injection is fully supported in Resend's Batch API. Each email in the batch carries its own set of tags, which are preserved in the corresponding webhook events.

Tags are returned in Resend webhook payloads and read by the webhook processor + event forwarder. See [Webhook Processor Spec](../modules/webhook-processor.md) and [Event Forwarder Spec](../modules/event-forwarder.md).

## `ensureSubscription()` Call Site

Subscriptions are created **lazily** during broadcast send, not during cohort import:

```typescript
// In send-broadcast Inngest function, after filtering:
const { subscribed } = await subscriptions.filterSubscribed({ cohortMembers: members });

// For each recipient that doesn't have a subscription record yet,
// ensureSubscription creates one with status='subscribed'
for (const recipient of subscribed) {
  await subscriptions.ensureSubscription(
    recipient.posthogDistinctId,
    recipient.email
  );
}
```

**Why lazy creation:** Cohort membership is dynamic in PostHog. Creating subscriptions eagerly on cohort import would create stale records for people who leave cohorts before any email is sent. Lazy creation ensures subscription records only exist for people who actually receive emails.

## Connection Setup: Module Calls

When the admin configures PostHog or Resend connections:

```
POST /api/connections/posthog
  │
  ├─ 1. Validate request body (Zod schema: apiKey, projectApiKey, projectId, instanceUrl)
  ├─ 2. Create temporary PostHog client with provided keys
  ├─ 3. posthog.validateConnection() — tests Personal API Key validity
  │     → Return 502 if validation fails
  ├─ 4. Store keys in Supabase Vault:
  │     ├─ vault.create_secret(apiKey)
  │     └─ vault.create_secret(projectApiKey)
  ├─ 5. Upsert posthog_connections row (with Vault secret IDs)
  └─ 6. Return 200 with connection status

POST /api/connections/resend
  │
  ├─ 1. Validate request body (Zod schema)
  ├─ 2. Create temporary Resend client with provided key
  ├─ 3. resend.validateConnection() — tests API key validity
  │     → Return 502 if validation fails
  ├─ 4. Store API key in Supabase Vault: vault.create_secret()
  ├─ 5. Upsert resend_connections row (with Vault secret ID)
  └─ 6. Return 200 with connection status
```

## Unsubscribe Flow: Module Calls

```
GET /unsubscribe/:sendId
  │
  ├─ 1. Look up broadcast_send by ID
  ├─ 2. Look up subscription by email
  ├─ 3. Render unsubscribe confirmation page
  └─ 4. Return HTML

POST /unsubscribe/:sendId
  │
  ├─ 1. Look up broadcast_send by ID
  ├─ 2. subscriptions.unsubscribe(distinctId, 'user_request')
  ├─ 3. Fire PostHog event: posthog.capture({ event: 'email_unsubscribed', ... })
  └─ 4. Return success HTML
```

## Inngest Handler Co-Mounting

The Inngest serve handler is mounted as a route in the same Bun.serve instance:

```typescript
// src/routes/index.ts
import { serve } from 'inngest/bun';
import { inngest } from '@/inngest/client';
import { sendBroadcast, sendBatch, purgeExpiredData } from '@/inngest/functions';

const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch, purgeExpiredData],
});

// Mount at /api/inngest
router.post('/api/inngest', (req) => inngestHandler(req));
router.put('/api/inngest', (req) => inngestHandler(req));
```

Inngest Cloud calls `PUT /api/inngest` for function registration and `POST /api/inngest` for function execution. Both are handled by the same serve handler.

## Inngest Event Schemas

All Inngest events are typed using Inngest's event typing system. Below are the TypeScript interfaces for each event used in HogCaster:

```typescript
// Event: broadcast/send
// Triggered by POST /api/broadcasts/:id/send when the admin initiates a broadcast.
// The send-broadcast Inngest function handles this event.
interface BroadcastSendEvent {
  name: 'broadcast/send';
  data: {
    broadcastId: string;
  };
}

// Event: broadcast/send-batch
// Emitted by the send-broadcast function during fan-out.
// One event per batch of recipients. The send-batch Inngest function handles this event.
interface BroadcastSendBatchEvent {
  name: 'broadcast/send-batch';
  data: {
    broadcastId: string;
    batchIndex: number;
    totalBatches: number;
    recipients: Array<{
      email: string;
      posthogDistinctId: string;
      properties: Record<string, unknown>;
    }>;
  };
}
```

These event types are registered with the Inngest client so that `inngest.send()` calls and function triggers are fully type-checked:

```typescript
// src/inngest/client.ts
import { Inngest } from 'inngest';

type Events = {
  'broadcast/send': BroadcastSendEvent;
  'broadcast/send-batch': BroadcastSendBatchEvent;
};

export const inngest = new Inngest({ id: 'hogcaster', schemas: new EventSchemas().fromRecord<Events>() });
```

### Batch Execution Ordering

Inngest guarantees FIFO ordering within a single function's queue. When `send-broadcast` fans out batch events via `step.sendEvent()`, they enter the `send-batch` function queue in FIFO order. Key implications:

| Scenario | Ordering | Impact on HogCaster |
|----------|----------|---------------------|
| Batch events entering `send-batch` queue | FIFO (guaranteed) | No impact — batches are independent |
| Retried batch events | May violate FIFO | No impact — each batch operates on its own recipients |
| Events triggering different functions | No ordering guarantee | N/A in v1 (each event type has one handler) |

Batch ordering does not affect correctness. Each `send-batch` invocation processes its own recipient slice independently. The atomic counter pattern for completion tracking (see [Inngest Functions Spec — Broadcast Completion Tracking](../modules/inngest-functions.md#broadcast-completion-tracking)) works regardless of completion order.

## Durable Execution Patterns

### `match` vs `if` Mutual Exclusivity

Inngest configuration options that involve event matching (such as `step.waitForEvent()` and `cancelOn`) support two ways to identify matching events: `match` and `if`. These parameters are **mutually exclusive** — you cannot use both in the same configuration object.

| Parameter | Purpose | Example |
|-----------|---------|---------|
| `match` | Simple equality check on a single property shared between the triggering event and the target event. | `match: 'data.broadcastId'` |
| `if` | Complex conditional logic using CEL expressions. Useful for multi-field matching or logical operators. | `if: 'event.data.id == async.data.id && event.data.type == "urgent"'` |

**Best Practice:** Use `match` for simple ID-based correlations; use `if` only when complex logic is required.

### `step.waitForEvent()` Race Conditions

Events sent **before** a function reaches its `step.waitForEvent()` call will not be caught. In parent-child patterns, if a child function completes and sends its "done" event before the parent executes the wait step, the parent will wait until the timeout expires.

**Mitigation:**
- For parent-child patterns where completion must be guaranteed, use `step.invoke()` which provides built-in tracking.
- Use database-backed status flags that the parent checks after a `waitForEvent` timeout or before entering the wait step.

### Concurrency and Flow Control

HogCaster uses Inngest's concurrency and throttling features to manage system load and respect external API limits.

| Mechanism | HogCaster Usage | Key Behavior |
|-----------|-----------------|--------------|
| **Concurrency** | `send-broadcast` (limit: 1) | Prevents parallel sends of the same broadcast, ensuring data consistency. |
| **Throttling** | `send-batch` (limit: 2/sec) | Matches Resend's default rate limits. Lossless: excess runs are queued, not skipped. |
| **Exclusion** | Sleeping functions | Functions in `step.sleep()` or `step.sleepUntil()` **do not count** against concurrency limits. |

**Architectural Note:** The exclusion of sleeping functions from concurrency limits is critical for HogCaster v1.1's scheduled sends. A broadcast waiting for its scheduled time doesn't block other broadcasts from starting their orchestration phase.

## Full Request Lifecycle

### Example: API Request (GET /api/broadcasts)

```
Browser → GET /api/broadcasts (HX-Request: true)
  │
  ├─ Bun.serve receives request
  ├─ CORS middleware adds headers
  ├─ Auth middleware extracts JWT from cookie → validates → sets ctx.auth
  ├─ Router matches GET /api/broadcasts → broadcastHandlers.list
  ├─ Handler calls db.broadcasts.list({ limit, offset, status })
  ├─ Handler checks isHtmxRequest(req)
  │   ├─ true → render HTML partial (table rows only)
  │   └─ false → render full page or JSON
  └─ Return Response
```

### Example: Webhook (POST /api/webhooks/resend)

```
Resend → POST /api/webhooks/resend
  │
  ├─ Bun.serve receives request
  ├─ CORS middleware (no-op for server-to-server)
  ├─ CSRF middleware SKIPS (webhook exempt)
  ├─ Auth middleware SKIPS (webhook exempt)
  ├─ Router matches POST /api/webhooks/resend → webhookHandlers.resend
  ├─ Verify HMAC signature (synchronous)
  ├─ Parse payload (synchronous)
  ├─ Dedup check (database query)
  ├─ Transaction: update broadcast_sends + subscription + stats
  ├─ Return 200 (synchronous work complete)
  └─ Fire-and-forget: PostHog event capture (async)
```

## Error Propagation Strategy

### Module Errors → HTTP Responses

When a route handler calls a module and receives a `Result` error, it maps the error to an HTTP response using the error code:

```typescript
// src/routes/middleware/error-handler.ts
import { errorToStatusCode } from '@/lib/result';

function handleModuleError(error: { code: string; message: string }): Response {
  const statusCode = errorToStatusCode(error);
  return Response.json(
    { error: { code: error.code, message: error.message } },
    { status: statusCode }
  );
}

// Usage in a route handler
async function handleGetBroadcast(req: Request, ctx: RequestContext) {
  const result = await broadcastManager.get(ctx.params.id);
  if (!result.ok) return handleModuleError(result.error);
  return renderPage(broadcastDetailTemplate(result.value), req);
}
```

See [Result Type Spec](../shared/result-type.md#http-status-code-mapping) for the full error code → status code mapping.

### HTMX Error Responses

For HTMX requests (detected by `HX-Request` header), errors are returned as HTML fragments instead of JSON:

```typescript
function handleModuleError(error: { code: string; message: string }, req: Request): Response {
  const statusCode = errorToStatusCode(error);

  if (isHtmxRequest(req)) {
    // Return an HTML error fragment that HTMX can swap in
    return new Response(
      `<div class="error-message" role="alert">${escapeHtml(error.message)}</div>`,
      { status: statusCode, headers: { 'Content-Type': 'text/html' } }
    );
  }

  return Response.json(
    { error: { code: error.code, message: error.message } },
    { status: statusCode }
  );
}
```

## Transaction Boundaries

### Operations Requiring Transactions

| Operation | Transaction Scope | Reason |
|-----------|------------------|--------|
| Webhook processing | `hogcaster_webhook_events` INSERT + `hogcaster_broadcast_sends` UPDATE + stats increment | Must be atomic; partial commit could cause dedup to pass but status not updated |
| Broadcast delete | `hogcaster_broadcasts` DELETE + `hogcaster_broadcast_sends` DELETE | Cascade must be atomic |
| Connection save | Vault secret INSERT + `hogcaster_*_connections` UPSERT | API key and connection record must be saved together |

### Rollback Behavior

```typescript
// Webhook processing transaction
await db.transaction(async (tx) => {
  await tx.webhookEvents.insert({ event_id: svixId, event_type: eventType });
  await tx.broadcastSends.updateStatus(sendId, eventType, timestamp);
  await tx.query('SELECT hogcaster_increment_broadcast_stats($1, $2)', [broadcastId, eventType]);
  // If any step fails, all changes are rolled back
  // The webhook will be retried by Resend and the dedup check will pass on retry
});
```

### Operations NOT Requiring Transactions

| Operation | Reason |
|-----------|--------|
| Broadcast CRUD | Single-table operations; no consistency risk |
| Subscription status update | Single-row update; idempotent |
| PostHog event capture | Fire-and-forget; failure doesn't affect correctness |

## Startup Initialization

### Initialization Checklist

The application startup sequence must complete these steps in order:

```typescript
// src/index.ts
async function startServer() {
  // 1. Environment validation — fail fast if required vars are missing
  validateEnvironment([
    'DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY', 'INNGEST_EVENT_KEY',
    'INNGEST_SIGNING_KEY', 'APP_URL', 'RESEND_WEBHOOK_SECRET',
  ]);

  // 2. Database connection — verify Postgres is reachable
  const db = await connectDatabase(process.env.DATABASE_URL!);
  await db.query('SELECT 1'); // Health check query

  // 3. Supabase Auth initialization
  const supabase = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  // 4. Module factory initialization
  const modules = await initializeModules(db);

  // 5. Route registration
  // createRouter() captures `modules` and `supabase` in closure.
  // On each request, the router creates a fresh RequestContext and injects
  // modules into ctx.modules, making them available to all handlers.
  const router = createRouter(modules, supabase);

  // 6. Start HTTP server
  Bun.serve({
    port: parseInt(process.env.PORT || '3000'),
    fetch: router.handle,
  });

  // 7. Health check ready — /api/health now returns 200
  console.log(`HogCaster listening on port ${process.env.PORT || 3000}`);
}
```

### Startup Failure Behavior

| Failure | Behavior |
|---------|----------|
| Missing env var | Process exits with error listing missing variables |
| Database unreachable | Process exits with connection error (Vercel will retry) |
| Supabase Auth init fails | Process exits (auth is required for all routes) |

## Transaction Context Passing

Repository methods accept an optional `tx` parameter (database transaction handle). When present, queries run within the transaction; when absent, they use the default pool.

```typescript
// Pattern: repository methods accept optional transaction
async update(id: string, data: Partial<Broadcast>, tx?: DatabaseTransaction) {
  const client = tx ?? db;
  return client.from('hogcaster_broadcasts').update(data).eq('id', id);
}

// Module manager methods that need transactions create them
async processWebhook(event: WebhookEvent) {
  await db.transaction(async (tx) => {
    await webhookEvents.insert(event.id, tx);
    await subscriptions.updateStatus(event.email, newStatus, tx);
    await broadcasts.incrementStats(event.broadcastId, event.type, tx);
  });
}
```

## Inngest Function Dependencies

Inngest functions import modules from a shared module that initializes them lazily. This is critical because API keys are stored in the database (not env vars) and must be fetched at runtime.

```typescript
// src/inngest/dependencies.ts
import type { Modules } from '@/libmodules';

let cached: Modules | null = null;

export async function getModules(): Promise<Modules> {
  if (cached) return cached;
  cached = await initializeModules(db);
  return cached;
}
```

Each Inngest function calls `getModules()` at the start of execution:

```typescript
export const sendBatch = inngest.createFunction(
  { id: 'send-batch', /* ... */ },
  { event: 'broadcast/send-batch' },
  async ({ event, step }) => {
    const { resendClient, subscriptions } = await getModules();
    // ... use modules
  }
);
```

Lazy initialization ensures modules are created once per Vercel function invocation and reused across steps within the same function run.

## Graceful Degradation

### External Service Unavailability

When PostHog or Resend APIs are unavailable, HogCaster degrades gracefully rather than failing entirely:

| Service | When Unavailable | Behavior |
|---------|-----------------|----------|
| **PostHog API** (read) | Cohort picker, broadcast creation | Return error: "Unable to fetch cohorts. Check your PostHog connection." CohortPicker shows error state with retry button. |
| **PostHog API** (capture) | Event forwarding in webhook handler | Fire-and-forget capture silently fails; log error. Webhook processing continues successfully. |
| **Resend API** | Email sending in Inngest function | Inngest retries with exponential backoff. After all retries exhausted, `onFailure` handler records batch failure. Note: `onFailure` receives `inngest/function.failed` system event; original event is at `event.data.event`. See [inngest-functions.md](../modules/inngest-functions.md#understanding-onfailure-event-structure). |
| **Resend webhooks** | Incoming webhook processing | If webhook handler returns 500, Resend retries automatically (up to 6 times over 24h). |
| **Inngest Cloud** | Triggering background jobs | `inngest.send()` call fails; `sendNow()` returns error. Admin sees "Failed to start send" toast. |
| **Supabase/Postgres** | Any database operation | All operations fail; most API routes return 500. Health check returns unhealthy. |

### Design Principle

The webhook handler is the most critical path for degradation. It must always return 200 for successfully processed webhooks, even if PostHog capture fails. Database writes (dedup, status updates, subscription changes) are the synchronous critical path; PostHog capture is fire-and-forget.

## Module Dependency Graph

```
                  ┌──────────────┐
                  │  API Router  │
                  └──────┬───────┘
                         │
          ┌──────────────┼──────────────┐
          │              │              │
          ▼              ▼              ▼
   ┌─────────────┐ ┌──────────┐ ┌────────────────┐
   │  broadcast-  │ │ webhook- │ │  unsubscribe-  │
   │  manager     │ │ processor│ │  handler        │
   └──────┬───────┘ └────┬─────┘ └───────┬────────┘
          │              │               │
   ┌──────┼──────┐  ┌────┼─────┐        │
   │      │      │  │    │     │        │
   ▼      ▼      ▼  ▼    ▼     ▼        ▼
┌──────┐┌───────┐┌────┐┌──────┐┌──────────────┐
│ post ││resend ││sub-││event ││subscription- │
│ hog- ││client ││scr-││for-  ││manager       │
│client││       ││mgr ││warder││              │
└──────┘└───────┘└────┘└──────┘└──────────────┘
   │                      │
   ▼                      ▼
┌──────────────────────────────┐
│         email-renderer       │
└──────────────────────────────┘
```

Arrow direction = "calls". No module imports another module directly; all communication goes through the public interfaces defined in individual module specs.

## Idempotency & Webhook Reliability

### Project-Wide Idempotency Strategy

HogCaster uses deterministic idempotency keys at every boundary where duplicate execution could cause harm:

| Boundary | Idempotency Key | Mechanism |
|----------|----------------|-----------|
| Inngest event dedup | `broadcast-send-batch-${broadcastId}-${batchIndex}` | Event-level `id` field; 24h dedup window |
| Inngest function dedup | `event.data.broadcastId` | Function-level `idempotency` config; one execution per broadcast per 24h |
| Inngest step memoization | Step ID (e.g., `'load-broadcast'`) | Completed steps not re-executed on function retry |
| Email sends (Resend batch API) | `${broadcastId}-batch-${batchIndex}` | `Idempotency-Key` HTTP request header; Resend deduplicates within 24h |
| Gmail threading prevention | `${broadcastId}-${posthogDistinctId}` | `X-Entity-Ref-ID` email header; prevents Gmail from collapsing unrelated broadcasts into one thread |
| `hogcaster_broadcast_sends` records | `${broadcastId}-${email}` | `ON CONFLICT (idempotency_key) DO NOTHING`; defense-in-depth alongside Inngest-native dedup |
| Webhook deduplication | `svix-id` header value | Lookup in `hogcaster_webhook_events` table before processing |
| PostHog event capture | `email_id` + event type | PostHog deduplicates by distinct_id + event + timestamp |

### Resend Webhook Delivery Guarantees

Resend uses Svix for webhook delivery, which provides **at-least-once** delivery:

| Property | Behavior |
|----------|----------|
| Delivery guarantee | At-least-once (may deliver duplicates) |
| Retry attempts | Up to 6 retries on failure |
| Retry schedule | Exponential backoff: ~5s, ~5m, ~30m, ~2h, ~5h, ~10h |
| Success criteria | Any 2xx response from the endpoint |
| Failure criteria | Non-2xx response, connection timeout, or no response |
| Maximum delivery window | ~24 hours from initial attempt |

**Required dedup behavior:** Because Resend guarantees at-least-once delivery, the webhook processor **must** check the `hogcaster_webhook_events` table for the `svix-id` before processing. Duplicate webhooks must return 200 without re-processing.

### Out-of-Order Event Handling

Resend does not guarantee webhook delivery order. For example, an `email.opened` event could arrive before `email.delivered`. The webhook processor handles this using **timestamp comparison**, not state machine transitions:

```typescript
// In webhook handler: use timestamp comparison for status updates
async function updateSendStatus(
  sendId: string,
  eventType: ResendEventType,
  eventTimestamp: string
) {
  // Only update if the new event is more recent than the current status
  // This handles out-of-order delivery gracefully
  await db.query(`
    UPDATE hogcaster_broadcast_sends
    SET status = $1, status_updated_at = $2
    WHERE id = $3
    AND (status_updated_at IS NULL OR status_updated_at < $2)
  `, [mapEventTypeToStatus(eventType), eventTimestamp, sendId]);
}
```

**Event priority** (higher = more significant, always overwrites regardless of timestamp):
1. `email.bounced` / `email.complained` — terminal negative states, always apply
2. `email.clicked` → `email.opened` → `email.delivered` → `email.sent` — progression states, use timestamp comparison

```typescript
function mapEventTypeToStatus(eventType: ResendEventType): string {
  const statusMap: Record<string, string> = {
    'email.sent': 'sent',
    'email.delivered': 'delivered',
    'email.opened': 'opened',
    'email.clicked': 'clicked',
    'email.bounced': 'bounced',
    'email.complained': 'complained',
    'email.delivery_delayed': 'delivery_delayed',
    'email.failed': 'failed',
  };
  return statusMap[eventType] ?? 'unknown';
}

// Bounce, complaint, and failed always overwrite, regardless of timestamp
const TERMINAL_EVENTS = ['email.bounced', 'email.complained', 'email.failed'];
```

### Webhook Replay Protection

The combination of three mechanisms provides complete replay protection:

1. **Timestamp validation**: Reject webhooks with `svix-timestamp` older than 5 minutes (see [Security Spec](../auth/security.md))
2. **Event deduplication**: Check `hogcaster_webhook_events` table by `svix-id` before processing
3. **Idempotent database operations**: `hogcaster_broadcast_sends` uses timestamp comparison for status updates

## See Also

- [API Conventions Spec](../api/conventions.md) — error format, content negotiation, middleware
- [API Endpoints Spec](../api/endpoints.md) — endpoint definitions
- [Webhook Processor Spec](../modules/webhook-processor.md) — webhook verification and parsing
- [Broadcast Manager Spec](../modules/broadcast-manager.md) — send orchestration
- [Subscription Manager Spec](../modules/subscription-manager.md) — subscription state
- [Event Forwarder Spec](../modules/event-forwarder.md) — webhook → PostHog transform
- [Inngest Functions Spec](../modules/inngest-functions.md) — background job patterns
- [Authentication Spec](../auth/authentication.md) — auth middleware
- [Deployment Spec](../ops/deployment.md) — Bun.serve configuration
- [Security Spec](../auth/security.md) — webhook signature verification and replay protection

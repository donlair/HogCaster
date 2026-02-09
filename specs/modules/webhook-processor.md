# Webhook Processor Spec

## Overview

The webhook processor module handles incoming Resend webhooks. It:
- Verifies webhook signatures
- Parses and validates payloads
- Routes events to appropriate handlers

## Public Interface

### Types

```typescript
// Raw webhook input
export interface RawWebhookRequest {
  headers: Record<string, string>;
  body: string; // Raw JSON string (needed for signature verification)
}

// Parsed webhook event
export interface WebhookEvent {
  id: string;
  type: WebhookEventType;
  createdAt: Date;
  data: WebhookEventData;
}

export type WebhookEventType =
  | 'email.sent'
  | 'email.delivered'
  | 'email.opened'
  | 'email.clicked'
  | 'email.bounced'
  | 'email.complained'
  | 'email.delivery_delayed'
  | 'email.failed';

export interface WebhookEventData {
  emailId: string;
  from: string;
  to: string[];
  subject: string;
  tags?: Record<string, string>;  // Object format: { broadcast_id: "...", distinct_id: "..." }
  // Event-specific fields
  clickedLink?: string;      // For email.clicked
  bounceType?: string;       // For email.bounced: 'hard' | 'soft'
  bounceReason?: string;     // For email.bounced
  failedReason?: string;     // For email.failed
}

/**
 * Tag Format Note:
 *
 * Resend uses TWO different tag formats:
 * - Send API (input):   Array<{ name: string; value: string }>  — used when sending emails
 * - Webhook (output):   Record<string, string>                  — returned in webhook payloads
 *
 * When SENDING emails via Resend batch API, tags are set as:
 *   tags: [{ name: "broadcast_id", value: "bc_123" }]
 *
 * When RECEIVING webhooks from Resend, tags arrive as:
 *   tags: { "broadcast_id": "bc_123", "distinct_id": "user_456" }
 *
 * The WebhookEventData.tags field uses the webhook (object) format.
 * The ResendClient.SendEmailRequest.tags field uses the send (array) format.
 * See resend-client.md for the send format.
 */

// Configuration
export interface WebhookProcessorConfig {
  webhookSecret: string;
}

// Processing result
export interface ProcessResult {
  event: WebhookEvent;
  isDuplicate: boolean;
}
```

### Error Types

```typescript
export type WebhookErrorCode =
  | 'INVALID_SIGNATURE'    // Signature verification failed
  | 'MISSING_SIGNATURE'    // No signature header
  | 'INVALID_PAYLOAD'      // JSON parse error or schema mismatch
  | 'EXPIRED_TIMESTAMP'    // Webhook too old (replay protection)
  | 'UNKNOWN_EVENT_TYPE';  // Event type not recognized

export interface WebhookError {
  code: WebhookErrorCode;
  message: string;
}
```

### Functions

```typescript
// Verify webhook signature
export function verifySignature(
  payload: string,
  signature: string,
  secret: string,
  options?: { maxAgeSeconds?: number }
): Result<void, WebhookError>;

// Parse and validate webhook payload
export function parseWebhookPayload(
  body: string
): Result<WebhookEvent, WebhookError>;

// Full processing pipeline: verify + parse
export function processWebhook(
  request: RawWebhookRequest,
  config: WebhookProcessorConfig
): Result<ProcessResult, WebhookError>;

// Create processor with config (factory pattern)
export function createWebhookProcessor(
  config: WebhookProcessorConfig
): {
  process: (request: RawWebhookRequest) => Result<ProcessResult, WebhookError>;
  verifyOnly: (request: RawWebhookRequest) => Result<void, WebhookError>;
};
```

## Usage Examples

### Basic Processing

```typescript
import { createWebhookProcessor } from '@/modules/webhook-processor';

const processor = createWebhookProcessor({
  webhookSecret: config.RESEND_WEBHOOK_SECRET,
});

// In your webhook handler
app.post('/webhooks/resend', async (req, res) => {
  const result = processor.process({
    headers: req.headers,
    body: req.rawBody, // Important: need raw body for signature
  });

  if (!result.ok) {
    if (result.error.code === 'INVALID_SIGNATURE') {
      return res.status(401).json({ error: 'Invalid signature' });
    }
    return res.status(400).json({ error: result.error.message });
  }

  const { event, isDuplicate } = result.value;

  if (isDuplicate) {
    // Already processed, but return 200 to acknowledge
    return res.status(200).json({ status: 'duplicate' });
  }

  // Process the event
  await handleWebhookEvent(event);

  return res.status(200).json({ status: 'processed' });
});
```

### Signature Verification Only

```typescript
// If you need to verify before async processing
const verifyResult = processor.verifyOnly({
  headers: req.headers,
  body: req.rawBody,
});

if (!verifyResult.ok) {
  return res.status(401).json({ error: 'Unauthorized' });
}

// Queue for async processing
await queue.add('process-webhook', { body: req.rawBody });
return res.status(202).json({ status: 'queued' });
```

### Manual Verification

```typescript
import { verifySignature, parseWebhookPayload } from '@/modules/webhook-processor';

// Svix uses three separate headers for verification
const svixHeaders = {
  'svix-id': req.headers['svix-id'],
  'svix-timestamp': req.headers['svix-timestamp'],
  'svix-signature': req.headers['svix-signature'],
};

const verifyResult = verifySignature(
  req.rawBody,
  svixHeaders,
  config.RESEND_WEBHOOK_SECRET,
  { maxAgeSeconds: 300 } // Reject webhooks older than 5 minutes
);

if (!verifyResult.ok) {
  console.error('Signature verification failed:', verifyResult.error);
  return;
}

const parseResult = parseWebhookPayload(req.rawBody);
if (!parseResult.ok) {
  console.error('Invalid payload:', parseResult.error);
  return;
}

const event = parseResult.value;
```

## Webhook Payload Schemas

### Common Payload Structure

All Resend webhook payloads follow this envelope format:

```json
{
  "type": "email.<event_type>",
  "created_at": "2024-01-15T12:00:00.000Z",
  "data": {
    "email_id": "ae2014de-c168-4c61-8267-70d2662a1ce1",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### Tags, broadcast_id, and template_id in All Events

**Important guarantee:** When tags (including `broadcast_id`, `template_id`, or any custom tags) are set at send time via the Resend API, they appear in **ALL** subsequent webhook events for that email:
- `email.sent`
- `email.delivered`
- `email.opened`
- `email.clicked`
- `email.bounced`
- `email.complained`
- `email.delivery_delayed`
- `email.failed`

This is a core Resend behavior that HogCaster relies on for correlation:
- Tags enable tracking an email through its entire lifecycle
- The `broadcast_id` tag links webhook events back to the originating broadcast
- The `distinct_id` tag identifies the PostHog person across all events
- No need to look up metadata per event type — tags are always present when set

The tags format in webhooks is always `Record<string, string>` (object format), regardless of event type. See the "Tag Format Note" above for the distinction between send format (array) and webhook format (object).

### email.sent

```json
{
  "type": "email.sent",
  "created_at": "2024-01-15T12:00:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.delivered

```json
{
  "type": "email.delivered",
  "created_at": "2024-01-15T12:00:05.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.bounced

```json
{
  "type": "email.bounced",
  "created_at": "2024-01-15T12:00:05.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["bounced@example.com"],
    "subject": "Weekly Newsletter",
    "bounce": {
      "message": "The recipient's email address does not exist",
      "type": "Permanent",
      "subType": "Suppressed"
    },
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.complained

```json
{
  "type": "email.complained",
  "created_at": "2024-01-15T14:30:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.opened

```json
{
  "type": "email.opened",
  "created_at": "2024-01-15T13:00:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.clicked

```json
{
  "type": "email.clicked",
  "created_at": "2024-01-15T13:05:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "click": {
      "link": "https://example.com/article",
      "ipAddress": "203.0.113.1",
      "userAgent": "Mozilla/5.0..."
    },
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.delivery_delayed

```json
{
  "type": "email.delivery_delayed",
  "created_at": "2024-01-15T12:05:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "delayed_reason": "Greylisted by recipient server",
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### email.failed

```json
{
  "type": "email.failed",
  "created_at": "2024-01-15T12:00:00.000Z",
  "data": {
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "created_at": "2024-01-15T11:59:58.000Z",
    "from": "Acme <noreply@acme.com>",
    "to": ["user@example.com"],
    "subject": "Weekly Newsletter",
    "failed": {
      "reason": "reached_daily_quota"
    },
    "tags": { "broadcast_id": "bc_789", "distinct_id": "user_456" }
  }
}
```

### Field Requirements Matrix

| Field | sent | delivered | bounced | complained | opened | clicked | delivery_delayed | failed |
|-------|------|-----------|---------|------------|--------|---------|-----------------|--------|
| `email_id` | Required | Required | Required | Required | Required | Required | Required | Required |
| `created_at` | Required | Required | Required | Required | Required | Required | Required | Required |
| `from` | Required | Required | Required | Required | Required | Required | Required | Required |
| `to` | Required | Required | Required | Required | Required | Required | Required | Required |
| `subject` | Required | Required | Required | Required | Required | Required | Required | Required |
| `tags` | Optional | Optional | Optional | Optional | Optional | Optional | Optional | Optional |
| `bounce.type` | — | — | Required | — | — | — | — | — |
| `bounce.subType` | — | — | Optional | — | — | — | — | — |
| `bounce.message` | — | — | Optional | — | — | — | — | — |
| `click.link` | — | — | — | — | — | Required | — | — |
| `click.ipAddress` | — | — | — | — | — | Optional | — | — |
| `click.userAgent` | — | — | — | — | — | Optional | — | — |
| `delayed_reason` | — | — | — | — | — | — | Optional | — |
| `failed.reason` | — | — | — | — | — | — | — | Required |

## broadcast_send Lookup and Side Effects

### Mapping Webhooks to Broadcast Sends

When a webhook arrives, the processor looks up the corresponding `broadcast_sends` record:

```typescript
// 1. Extract emailId from webhook payload
const emailId = webhookEvent.data.emailId;

// 2. Find the broadcast_send record
const broadcastSend = await db.broadcastSends.findByResendEmailId(emailId);

if (!broadcastSend) {
  // Email was not sent by HogCaster (or record not found)
  // Log for debugging but return 200 to acknowledge the webhook
  logger.warn('No broadcast_send found for emailId', { emailId });
  return { status: 200 };
}

// 3. Update broadcast_send status and timestamp
await db.broadcastSends.update(broadcastSend.id, {
  status: mapWebhookTypeToStatus(webhookEvent.type),
  [`${webhookEvent.type.replace('email.', '')}_at`]: webhookEvent.createdAt,
});
```

### Status Mapping

| Webhook Event | broadcast_sends.status | Updated Field |
|--------------|----------------------|---------------|
| `email.sent` | `sent` | `sent_at` |
| `email.delivered` | `delivered` | `delivered_at` |
| `email.bounced` | `bounced` | `bounced_at` |
| `email.complained` | `complained` | `complained_at` |
| `email.opened` | `delivered` (unchanged) | `opened_at` |
| `email.clicked` | `delivered` (unchanged) | `clicked_at` |
| `email.delivery_delayed` | `sent` (unchanged) | `delayed_at` |
| `email.failed` | `failed` | `failed_at` |

### Bounce/Complaint Side Effects

Bounce and complaint events trigger **synchronous** subscription status updates before the webhook handler returns:

```typescript
if (webhookEvent.type === 'email.bounced') {
  const bounceData = webhookEvent.data.bounce;
  const isHardBounce = bounceData?.type === 'Permanent';

  if (isHardBounce) {
    // Hard bounce → immediately mark subscription as bounced (permanent)
    await subscriptions.processDeliveryEvent(broadcastSend.email, 'hard_bounce');
  } else {
    // Soft bounce → track count; suppress after threshold (3 in 7 days)
    await subscriptions.processDeliveryEvent(broadcastSend.email, 'soft_bounce');
  }
}

if (webhookEvent.type === 'email.complained') {
  // Spam complaints → immediately mark subscription as complained (permanent)
  await subscriptions.processDeliveryEvent(broadcastSend.email, 'complaint');
}
```

#### Hard vs Soft Bounce Distinction

| Resend `bounce.type` | Classification | Subscription Impact |
|----------------------|---------------|-------------------|
| `Permanent` | **Hard bounce** — mailbox doesn't exist | Status → `bounced` (permanent, no future sends) |
| `Temporary`, `Undetermined` | **Soft bounce** — temporary delivery failure | Track in `soft_bounces` table; status → `soft_bounced` after 3 in 7 days |

Hard bounces are permanent — the email address is invalid and should never be sent to again. Soft bounces are temporary — the address may work again later. See [Subscription Manager Spec](./subscription-manager.md#soft-bounce-recovery) for the recovery mechanism.

These updates are **synchronous** because they must be applied before any future sends to this address. A bounced/complained subscription will be filtered out by the subscription manager during future broadcast sends.

### PostHog Event Forwarding

After the webhook is processed and the response is returned (200), the event is forwarded to PostHog **asynchronously** via the event-forwarder:

```typescript
// Inside webhook handler, after all synchronous processing
const posthogResult = eventForwarder.transform(webhookEvent, { broadcastMetadata });

if (posthogResult.ok) {
  // Fire-and-forget: don't await, don't block webhook response
  posthog.capture(posthogResult.value.event).catch((err) => {
    logger.error('PostHog capture failed', { err, emailId });
  });
}

return Response.json({ status: 'processed' }, { status: 200 });
```

PostHog forwarding failures are **logged but never block** webhook processing. Resend must always receive a 200 response promptly.

## Transaction Boundaries

### Atomic Operations

When processing a webhook event, the following operations **must be atomic** (wrapped in a single database transaction):

1. Insert into `hogcaster_webhook_events` (deduplication record)
2. Update `hogcaster_broadcast_sends` status and timestamp
3. Call `hogcaster_increment_broadcast_stats()` for aggregate stats
4. Update subscription status (for bounce/complaint events)

If any step fails, the entire transaction rolls back. This ensures:
- No partial state updates (e.g., stats incremented but send not updated)
- Deduplication record is only committed if processing succeeds
- Subscription status is consistent with send status

All these tables are accessible via both the service role key and the `hogcaster_webhook` role.

### Database Failure Behavior

| Failure | Behavior | Rationale |
|---------|----------|-----------|
| Transaction rollback | Return **500** to Resend | Resend will retry the webhook |
| Connection timeout | Return **500** to Resend | Resend will retry |
| Constraint violation (dedup) | Return **200** (treat as duplicate) | Event was already processed |

### PostHog Forwarding is Non-Blocking

PostHog event capture is performed **after** the 200 response is returned to Resend:

```typescript
// 1. All synchronous DB work in transaction → COMMIT
// 2. Return 200 to Resend
// 3. Fire-and-forget: posthog.capture() with .catch() for error logging
```

PostHog forwarding failures are logged but **never cause a 500 response**. If PostHog is down:
- The webhook is still processed correctly (DB updates committed)
- The PostHog event is lost (no retry mechanism in v1.0)
- The event can be reconstructed from `broadcast_sends` data if needed

See [Integration Spec](../integration/module-wiring.md#webhook-processing-full-dispatch-chain) for the full dispatch chain.

## Signature Verification

### Resend Signature Format

Resend uses HMAC-SHA256 signatures. The signature header format:

```
svix-id: msg_xxx
svix-timestamp: 1234567890
svix-signature: v1,base64signature
```

### Recommended: Library Verification

Use the `svix` package or Resend SDK for verification to avoid manual implementation of the Svix signing scheme:

```typescript
import { Webhook } from 'svix';
const wh = new Webhook(process.env.RESEND_WEBHOOK_SECRET!);
const payload = wh.verify(rawBody, headers);
```

See [Security Spec](../auth/security.md#signature-verification) for both library and manual approaches.

### Manual Verification Steps

If implementing manually (zero-dependency fallback):

1. Extract `svix-id`, `svix-timestamp`, `svix-signature` from headers
2. Verify timestamp is within acceptable range (replay protection)
3. Construct signed payload: `${svix-id}.${svix-timestamp}.${body}`
4. Strip `whsec_` prefix from webhook secret and base64-decode to get raw HMAC key bytes
5. Compute HMAC-SHA256 with the decoded key bytes (not the raw secret string)
6. Compare with provided signature (timing-safe comparison)

### Replay Protection

Reject webhooks with timestamps older than configured threshold (default: 5 minutes).

## Event Deduplication

Webhooks may be sent multiple times. Deduplication options:

1. **Track by event ID**: Store processed event IDs in database
2. **Track by idempotency**: Use `svix-id` header as idempotency key

The processor indicates `isDuplicate: true` when:
- An event ID has been seen before
- The idempotency key was already processed

Caller decides whether to skip duplicate processing.

## Implementation Notes

### Raw Body Requirement

Signature verification requires the exact raw body as received. Frameworks that auto-parse JSON may modify whitespace. Use raw body middleware:

```typescript
// Express
app.use('/webhooks', express.raw({ type: 'application/json' }));

// Hono
app.use('/webhooks/*', async (c, next) => {
  c.set('rawBody', await c.req.text());
  await next();
});
```

### Timing-Safe Comparison

Always use timing-safe comparison for signatures to prevent timing attacks:

```typescript
import { timingSafeEqual } from 'crypto';

function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
```

### Response Codes

- **200**: Event processed successfully
- **202**: Event queued for processing
- **400**: Invalid payload
- **401**: Invalid signature
- **500**: Processing error (Resend will retry)

Always return 200/202 for successfully received webhooks, even if business logic fails (to prevent infinite retries).

### Avoiding 3xx Redirects

**Critical:** Svix (Resend's webhook delivery system) treats 3xx redirect responses as delivery failures and will retry the webhook. If any middleware, proxy, or load balancer in front of the webhook endpoint returns a redirect (301, 302, 307, 308), webhooks will fail.

**Requirements:**
- The `/api/webhooks/resend` endpoint must return a 2xx status code directly
- Do not use redirecting middleware (e.g., trailing slash redirects, HTTPS redirects) on the webhook route
- Ensure load balancers and reverse proxies pass through the response without modification
- Verify the endpoint is accessible at the exact URL registered in Resend (including trailing slash presence/absence)

See [Security Spec](../auth/security.md#webhook-response-codes) and [Deployment Spec](../ops/deployment.md#resend-webhook-setup) for configuration details.

## Testing

### Unit Tests

```typescript
describe('verifySignature', () => {
  it('accepts valid signature', () => {
    const result = verifySignature(validPayload, validSignature, secret);
    expect(result.ok).toBe(true);
  });

  it('rejects invalid signature', () => {
    const result = verifySignature(validPayload, 'wrong', secret);
    expect(result.ok).toBe(false);
    expect(result.error.code).toBe('INVALID_SIGNATURE');
  });

  it('rejects expired timestamp', () => {
    const oldTimestamp = Date.now() / 1000 - 600; // 10 minutes ago
    const result = verifySignature(payload, sig, secret, { maxAgeSeconds: 300 });
    expect(result.error.code).toBe('EXPIRED_TIMESTAMP');
  });
});

describe('parseWebhookPayload', () => {
  it('parses valid email.delivered event', () => {
    const result = parseWebhookPayload(deliveredEventJson);
    expect(result.ok).toBe(true);
    expect(result.value.type).toBe('email.delivered');
  });

  it('rejects invalid JSON', () => {
    const result = parseWebhookPayload('not json');
    expect(result.error.code).toBe('INVALID_PAYLOAD');
  });
});
```

### Test Fixtures

Create fixtures for each event type:

```typescript
export const fixtures = {
  'email.sent': { ... },
  'email.delivered': { ... },
  'email.opened': { ... },
  'email.clicked': { ... },
  'email.bounced': { ... },
  'email.complained': { ... },
};
```

## Dependencies

- Node.js `crypto` module for HMAC
- Result type utilities from `@/lib/result`

## Concurrency and Race Conditions

### Out-of-Order Webhook Events

Resend may deliver webhook events out of order. For example, an `email.opened` event may arrive before `email.delivered`. The processor handles this gracefully:

1. **Timestamp fields are always set**: Each event type sets its own timestamp field (e.g., `opened_at`), regardless of current status
2. **Status only moves forward**: The status mapping ensures delivered/opened/clicked events don't overwrite a more "terminal" status (bounced, complained)
3. **Deduplication prevents double-processing**: The `webhook_events` table ensures each event ID is processed exactly once

### Concurrent Webhook Events for Same Email

Multiple webhooks for the same email may arrive simultaneously (e.g., `delivered` and `opened` within milliseconds). The database transaction with the `webhook_events` UNIQUE constraint handles this:

- First event: Succeeds, processes normally
- Concurrent event: The `INSERT INTO hogcaster_webhook_events` fails with a unique constraint violation → treated as duplicate → returns 200

### Observability

Log these key points for operational visibility:

```typescript
// On successful webhook processing
logger.info('Webhook processed', {
  eventType: event.type,
  emailId: event.data.emailId,
  broadcastId: tags?.broadcast_id,
  processingTimeMs: Date.now() - startTime,
});

// On duplicate detection
logger.debug('Webhook duplicate skipped', {
  eventId: event.id,
  eventType: event.type,
});

// On signature failure
logger.warn('Webhook signature verification failed', {
  svixId: headers['svix-id'],
  ip: req.headers.get('x-forwarded-for'),
});

// On processing error
logger.error('Webhook processing failed', {
  eventType: event.type,
  emailId: event.data?.emailId,
  error: error.message,
});
```

## Persistent Deduplication

In addition to in-memory deduplication, the processor stores processed event IDs in the `hogcaster_webhook_events` table for persistent deduplication across serverless function invocations. See [Data Schema Spec](../data/schema.md) for the `hogcaster_webhook_events` table definition.

## See Also

- [Resend API Research](../../research/resend.md) - Webhook documentation
- [Event Forwarder Spec](./event-forwarder.md) - Transforms events to PostHog format
- [Subscription Manager Spec](./subscription-manager.md) - Handles bounce/complaint events
- [Security Spec](../auth/security.md) - Webhook signature verification and replay protection
- [Data Schema Spec](../data/schema.md) - `hogcaster_webhook_events` table for idempotency

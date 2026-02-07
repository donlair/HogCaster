# Resend Client Spec

## Overview

The Resend client module provides a typed interface for sending emails via the Resend API. It handles:
- Sending individual emails
- Batch email sending
- Rate limit awareness

## Public Interface

### Types

```typescript
// Configuration
export interface ResendConfig {
  apiKey: string;
}

// Email
export interface EmailAddress {
  email: string;
  name?: string;
}

export interface SendEmailRequest {
  from: EmailAddress | string;
  to: EmailAddress | string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: EmailAddress | string;
  tags?: EmailTag[];
  headers?: Record<string, string>;
}

export interface EmailTag {
  name: string;
  value: string;
}

export interface SendEmailResponse {
  id: string; // Resend email ID
}

// Batch
export interface BatchSendRequest {
  emails: SendEmailRequest[];
  idempotencyKey?: string;  // Set as Idempotency-Key HTTP request header
}

export interface BatchSendResponse {
  data: Array<{ id: string }>;
}
```

### Error Types

```typescript
export type ResendErrorCode =
  | 'UNAUTHORIZED'                    // Invalid API key
  | 'VALIDATION_ERROR'                // Invalid email data
  | 'RATE_LIMITED'                    // Too many requests (2/sec default)
  | 'DAILY_LIMIT'                     // Daily send limit reached
  | 'IDEMPOTENCY_KEY_INVALID'         // Idempotency key format invalid (400)
  | 'IDEMPOTENT_REQUEST_MISMATCH'     // Same key, different payload (409)
  | 'CONCURRENT_IDEMPOTENT_REQUEST'   // Same key already processing (409)
  | 'NETWORK_ERROR'                   // Connection failed
  | 'UNKNOWN';

export interface ResendError {
  code: ResendErrorCode;
  message: string;
  statusCode?: number;
  retryAfter?: number; // seconds, for rate limiting
}
```

### Idempotency Error Handling

Resend returns specific error responses when idempotency key issues occur. These errors are critical for Inngest retry logic:

| Error Code | HTTP Status | Resend Error Type | Meaning | Retry Strategy |
|------------|-------------|-------------------|---------|----------------|
| `IDEMPOTENCY_KEY_INVALID` | 400 | `invalid_idempotency_key` | Idempotency key format is invalid (must be 1-256 characters) | **Fail-fast** — Fix key format, do not retry |
| `IDEMPOTENT_REQUEST_MISMATCH` | 409 | `invalid_idempotent_request` | Same idempotency key was used with a different request payload | **Fail-fast** — Indicates a bug in key generation logic |
| `CONCURRENT_IDEMPOTENT_REQUEST` | 409 | `concurrent_idempotent_requests` | A request with the same idempotency key is currently being processed | **Retry with backoff** — Temporary conflict, safe to retry |

#### Handling Strategy

The Resend client should surface these errors to the caller (Inngest functions) without implementing retry logic:

```typescript
// Example: Detecting idempotency errors
const result = await resend.sendBatch({
  emails: chunk,
  idempotencyKey: `${broadcastId}-batch-${batchIndex}`,
});

if (!result.ok) {
  switch (result.error.code) {
    case 'IDEMPOTENCY_KEY_INVALID':
      // Fail-fast: Key format is invalid
      // Log the error and alert — this indicates a bug in key generation
      logger.error('Invalid idempotency key format', { key: idempotencyKey });
      throw new NonRetryableError(result.error.message);

    case 'IDEMPOTENT_REQUEST_MISMATCH':
      // Fail-fast: Same key, different payload
      // This indicates a serious bug — same key used for different broadcasts
      logger.error('Idempotency key collision detected', {
        key: idempotencyKey,
        broadcastId,
      });
      throw new NonRetryableError(result.error.message);

    case 'CONCURRENT_IDEMPOTENT_REQUEST':
      // Retry: Temporary conflict, Resend is still processing the first request
      // Let Inngest handle retry with exponential backoff
      logger.warn('Concurrent idempotent request, will retry', { key: idempotencyKey });
      throw new Error(result.error.message); // Inngest will retry

    // ... other error types
  }
}
```

**Important:** The Resend client does NOT implement retry logic. It surfaces these errors to Inngest, which handles retries according to the function's retry configuration. Only `CONCURRENT_IDEMPOTENT_REQUEST` should be retried — the other two indicate bugs and should fail fast.

### Client Interface

```typescript
export interface ResendClient {
  // Connection validation
  validateConnection(): Promise<Result<void, ResendError>>;

  // Send single email
  send(email: SendEmailRequest): Promise<Result<SendEmailResponse, ResendError>>;

  // Send batch (max 100 emails per request)
  sendBatch(
    request: BatchSendRequest
  ): Promise<Result<BatchSendResponse, ResendError>>;
}
```

### Factory Function

```typescript
export function createResendClient(config: ResendConfig): ResendClient;
```

## Usage Examples

### Connection Validation (Setup Flow)

```typescript
import { createResendClient } from '@/modules/resend-client';

const resend = createResendClient({ apiKey: config.RESEND_API_KEY });

// Validate connection during setup
const validationResult = await resend.validateConnection();
if (!validationResult.ok) {
  console.error('Resend connection failed:', validationResult.error.message);
  // Handle invalid API key
  return;
}
console.log('Resend API key validated successfully');
```

### Single Email

```typescript
import { createResendClient } from '@/modules/resend-client';

const resend = createResendClient({ apiKey: config.RESEND_API_KEY });

const result = await resend.send({
  from: { email: 'news@example.com', name: 'Example News' },
  to: 'user@example.com',
  subject: 'Your Weekly Update',
  html: '<h1>Hello!</h1><p>Here is your update...</p>',
  tags: [
    { name: 'broadcast_id', value: 'bc_123' },
    { name: 'cohort_id', value: '456' },
  ],
});

if (!result.ok) {
  console.error('Send failed:', result.error.message);
  return;
}
console.log('Email sent:', result.value.id);
```

### Batch Sending

```typescript
const emails = recipients.map(r => ({
  from: 'news@example.com',
  to: r.email,
  subject: 'Weekly Newsletter',
  html: renderEmail(template, r.properties),
  tags: [{ name: 'broadcast_id', value: broadcastId }],
}));

// Split into chunks of 100 (Resend limit)
const chunks = chunkArray(emails, 100);

for (const chunk of chunks) {
  const result = await resend.sendBatch({ emails: chunk });
  if (!result.ok) {
    console.error('Batch failed:', result.error);
    // Handle partial failure
  }
}
```

### Batch Sending with Idempotency Keys

Use two layers of headers to prevent duplicates:
- **`Idempotency-Key`** (HTTP request header): Prevents duplicate API requests on retry. One key per batch request.
- **`X-Entity-Ref-ID`** (email header): Prevents Gmail from threading unrelated broadcast emails together. One key per email.

```typescript
const emails = recipients.map(r => ({
  from: 'news@example.com',
  to: r.email,
  subject: 'Weekly Newsletter',
  html: renderEmail(template, r.properties),
  tags: [{ name: 'broadcast_id', value: broadcastId }],
  // X-Entity-Ref-ID prevents Gmail from threading unrelated broadcast emails
  headers: {
    'X-Entity-Ref-ID': `${broadcastId}-${r.distinctId}`,
  },
}));

const result = await resend.sendBatch({
  emails,
  // Idempotency-Key prevents duplicate sends on retry (API-level dedup)
  idempotencyKey: `${broadcastId}-batch-${batchIndex}`,
});
```

## Implementation Notes

### Authentication

Uses Resend API Key:
- Header: `Authorization: Bearer <api_key>`

### Rate Limiting

Resend has strict rate limits:
- **Default**: 2 requests per second
- **Burst**: May allow short bursts
- Response includes `Retry-After` header when limited

The client should:
1. Return `RATE_LIMITED` error with `retryAfter` value
2. Not implement automatic retries (let Inngest handle with rate limiting)

**Rate limiting delegation to Inngest:** The Resend client deliberately does NOT implement retry logic, backoff, or rate limiting internally. Instead, it surfaces rate limit errors (429 responses) as `RATE_LIMITED` results. The calling Inngest function's `throttle` configuration (`{ limit: 2, period: "1s" }`) prevents exceeding Resend's rate limits at the orchestration layer. See [Inngest Functions Spec](./inngest-functions.md#rate-limiting-configuration).

### Connection Validation

The `validateConnection()` method tests the Resend API connection:
- Makes a lightweight API call (e.g., GET /domains or /api-keys)
- Returns success if the API key is valid
- Returns `UNAUTHORIZED` error if API key is invalid
- Returns `NETWORK_ERROR` if connection fails

Use this during setup flow to validate user-provided credentials before saving.

### Batch API

- Maximum 100 emails per batch request
- Returns array of IDs in same order as input
- **Tags supported:** The Batch API fully supports custom tags per email. This is essential for HogCaster's webhook correlation strategy.
- **Unsupported fields:** Only `attachments` and `scheduled_at` are currently unsupported in batch mode.
- **Failure mode:** The Resend batch API is **all-or-nothing** — either all emails in the batch are accepted (200), or the entire batch fails (4xx/5xx). There is no partial success where some emails are accepted and others are rejected in the same request.
- If any single email in the batch has a validation error (e.g., invalid email address), the entire batch is rejected with a 4xx error response (specific status code unverified in official docs; likely 400 or 422)

### Idempotency Keys for Batch Sends

Two mechanisms prevent duplicate emails:

1. **`Idempotency-Key` HTTP request header** (API-level dedup): Resend deduplicates batch requests with the same key. Set on the `BatchSendRequest.idempotencyKey` field.
   - **Key format**: `${broadcastId}-batch-${batchIndex}` — one key per batch request
   - Scoped per API key, expires after 24 hours
2. **`X-Entity-Ref-ID` email header** (Gmail threading prevention): Prevents Gmail from collapsing unrelated broadcast emails into a single thread. Set per email in the `headers` field.
   - **Key format**: `${broadcastId}-${distinctId}` — one key per email

```typescript
// API-level dedup (on the batch request)
const result = await resend.sendBatch({
  emails,
  idempotencyKey: `${broadcastId}-batch-${batchIndex}`,
});

// Gmail threading prevention (on each email)
headers: {
  'X-Entity-Ref-ID': `${broadcastId}-${distinctId}`,
}
```

### Error Handling for Partial Batch Failures

When a batch request fails, determine the failure mode:

1. **Full failure** (4xx/5xx status): No emails were sent; safe to retry entire batch
2. **Partial failure**: Some emails may have been sent

Handling partial failures:

```typescript
const result = await resend.sendBatch({ emails: chunk });

if (!result.ok) {
  if (result.error.code === 'VALIDATION_ERROR') {
    // One or more emails had invalid data
    // Log the error and skip the problematic emails
    console.error('Batch validation failed:', result.error.message);

    // Filter out invalid emails and retry valid ones
    const validEmails = filterValidEmails(chunk, result.error);
    if (validEmails.length > 0) {
      await resend.sendBatch({ emails: validEmails });
    }
  } else if (result.error.code === 'RATE_LIMITED') {
    // No emails sent; safe to retry after delay
    const delay = result.error.retryAfter ?? 1;
    await sleep(delay * 1000);
    // Retry the entire batch
  } else if (result.error.code === 'IDEMPOTENCY_KEY_INVALID' ||
             result.error.code === 'IDEMPOTENT_REQUEST_MISMATCH') {
    // Fail-fast: These indicate bugs in idempotency key generation
    // Do not retry — log and alert
    console.error('Idempotency error (non-retryable):', result.error);
    throw new NonRetryableError(result.error.message);
  } else if (result.error.code === 'CONCURRENT_IDEMPOTENT_REQUEST') {
    // Temporary conflict: another request with same key is in-flight
    // Safe to retry — let Inngest handle with backoff
    throw new Error(result.error.message);
  } else if (result.error.code === 'NETWORK_ERROR') {
    // Unknown state; use idempotency keys to safely retry
    // Idempotency-Key header ensures no duplicate batch sends
  }
}
```

**Best practice**: Always use idempotency keys so that retries are safe regardless of failure mode.

### Idempotency Key Requirement

**All broadcast batch sends MUST include both an `Idempotency-Key` and `X-Entity-Ref-ID` headers.** This is not optional — it is a correctness requirement for safe Inngest retries and proper Gmail behavior.

| Context | Key Format | Header | Purpose |
|---------|-----------|--------|---------|
| Batch request dedup | `${broadcastId}-batch-${batchIndex}` | `Idempotency-Key` (HTTP request header) | Prevents Resend from processing duplicate batch requests on retry |
| Gmail threading | `${broadcastId}-${posthogDistinctId}` | `X-Entity-Ref-ID` (email header) | Prevents Gmail from threading unrelated broadcast emails |

Callers of `sendBatch()` are responsible for:
1. Setting `idempotencyKey` on the `BatchSendRequest` (sent as `Idempotency-Key` HTTP header)
2. Setting `X-Entity-Ref-ID` in the `headers` field of each email (prevents Gmail threading)

### Email Tags

Tags are critical for webhook correlation:
- `broadcast_id`: Links email to broadcast
- `person_id`: Links email to PostHog person

Tags appear in webhook payloads, enabling event forwarding.

### Unsubscribe Headers

Every broadcast email **must** include RFC 8058 `List-Unsubscribe` and `List-Unsubscribe-Post` headers for CAN-SPAM compliance and one-click unsubscribe support in email clients (Gmail, Apple Mail, etc.):

```typescript
// Header construction in send-batch
headers: {
  'List-Unsubscribe': `<${APP_URL}/unsubscribe/${sendId}>`,
  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  'X-Entity-Ref-ID': `${broadcastId}-${distinctId}`,
}
```

| Header | Value | Purpose |
|--------|-------|---------|
| `List-Unsubscribe` | `<https://hogcaster.app/unsubscribe/{send_id}>` | URL for one-click unsubscribe; wrapped in angle brackets per RFC 2369 |
| `List-Unsubscribe-Post` | `List-Unsubscribe=One-Click` | Signals support for RFC 8058 one-click POST unsubscribe |
| `X-Entity-Ref-ID` | `${broadcastId}-${distinctId}` | Prevents Gmail from threading unrelated broadcast emails |

**Note:** API-level deduplication is handled separately by the `Idempotency-Key` HTTP request header (set via `BatchSendRequest.idempotencyKey`), not by `X-Entity-Ref-ID`.

The `send_id` in the unsubscribe URL is the `broadcast_sends.id` for this specific recipient. It is known after the `broadcast_sends` record is created (before or during the Resend batch send). See [Unsubscribe Handler Spec](./unsubscribe-handler.md) for the receiving endpoint.

These headers are passed via the `headers` field in `SendEmailRequest`, which maps directly to Resend's `headers` parameter.

### Other Headers

Custom headers can include:
- `X-Entity-Ref-ID`: Prevents Gmail from threading unrelated broadcast emails
- Other tracking headers as needed

## Webhook Management

The Resend client also provides methods for managing webhook endpoints in Resend. This is used during Resend connection setup to register HogCaster's webhook URL.

### Types

```typescript
export interface WebhookConfig {
  url: string;          // HogCaster's webhook endpoint URL
  events: string[];     // Event types to subscribe to
}

export interface CreateWebhookResponse {
  object: 'webhook';
  id: string;           // UUID
  signing_secret: string;
}

export interface WebhookEndpoint {
  id: string;
  url: string;
  events: string[];
  createdAt: string;
}
```

### Methods

```typescript
export interface ResendClient {
  // ... existing methods ...

  // Webhook management
  // Note: createWebhook returns a limited response (id, signing_secret).
  // Use getWebhook(id) or listWebhooks() to read back url and events.
  createWebhook(config: WebhookConfig): Promise<Result<CreateWebhookResponse, ResendError>>;
  getWebhook(id: string): Promise<Result<WebhookEndpoint, ResendError>>;
  listWebhooks(): Promise<Result<WebhookEndpoint[], ResendError>>;
  deleteWebhook(id: string): Promise<Result<void, ResendError>>;
}
```

### API Endpoints Reference

**Base URL:** `https://api.resend.com`

| Method | Path | Client Method | Description |
|--------|------|--------------|-------------|
| `POST` | `/emails` | `send()` | Send a single email |
| `POST` | `/emails/batch` | `sendBatch()` | Send up to 100 emails per request |
| `GET` | `/domains` | `listDomains()` | List verified sending domains |
| `GET` | `/api-keys` | `validateConnection()` | Validate API key (used for connection check) |
| `POST` | `/webhooks` | `createWebhook()` | Register HogCaster's webhook URL |
| `GET` | `/webhooks/:id` | `getWebhook()` | Get webhook details (url, events) |
| `GET` | `/webhooks` | `listWebhooks()` | Check existing webhook configuration |
| `DELETE` | `/webhooks/:id` | `deleteWebhook()` | Remove old webhook endpoints |

#### Authentication Header

```
Authorization: Bearer <resend_api_key>
```

#### Example Requests

```bash
# Send a single email
curl -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer re_123456789" \
  -H "Content-Type: application/json" \
  -d '{"from": "news@example.com", "to": "user@example.com", "subject": "Hello", "html": "<p>Hi</p>"}'

# Send a batch of emails
curl -X POST https://api.resend.com/emails/batch \
  -H "Authorization: Bearer re_123456789" \
  -H "Content-Type: application/json" \
  -d '[{"from": "news@example.com", "to": "a@example.com", "subject": "Hello", "html": "<p>Hi</p>"}]'

# List domains
curl https://api.resend.com/domains \
  -H "Authorization: Bearer re_123456789"
```

See [Webhook Processor Spec](./webhook-processor.md) for signature verification of incoming webhooks.

## Connection Setup Flow

During Resend connection setup, the client validates the API key and checks domain verification.

### Validation Steps

1. **Validate API key**: `validateConnection()` calls `GET /api-keys` to verify the key is valid
2. **Check domain verification**: `GET /domains` to confirm the sending domain is verified in Resend
3. **Register webhook**: `createWebhook()` to set up HogCaster's webhook endpoint in Resend with the required event subscriptions

### Required Webhook Events

When registering the webhook endpoint during Resend setup, subscribe to all email lifecycle events:

```typescript
const REQUIRED_WEBHOOK_EVENTS = [
  'email.sent',
  'email.delivered',
  'email.delivery_delayed',
  'email.bounced',
  'email.complained',
  'email.opened',
  'email.clicked',
];

// During connection setup:
const webhookResult = await resend.createWebhook({
  url: `${APP_URL}/api/webhooks/resend`,
  events: REQUIRED_WEBHOOK_EVENTS,
});

if (webhookResult.ok) {
  // critical: display this to the user to set as RESEND_WEBHOOK_SECRET env var
  const signingSecret = webhookResult.value.signing_secret;
}
```

All seven events are required for HogCaster's tracking, subscription management, and PostHog event forwarding to work correctly. Missing any event type would create blind spots in the delivery pipeline.

### Domain Validation

```typescript
export interface ResendClient {
  // ... existing methods ...

  // Check if sending domain is verified
  listDomains(): Promise<Result<ResendDomain[], ResendError>>;
}

export interface ResendDomain {
  id: string;
  name: string;
  status: 'verified' | 'pending' | 'not_started';
  createdAt: string;
}
```

During connection setup, verify the sending domain:

```typescript
const domains = await resend.listDomains();
if (domains.ok) {
  const fromDomain = fromEmail.split('@')[1];
  const domainVerified = domains.value.some(
    d => d.name === fromDomain && d.status === 'verified'
  );
  if (!domainVerified) {
    return err({
      code: 'VALIDATION_ERROR',
      message: `Domain "${fromDomain}" is not verified in Resend. Verify it first in the Resend dashboard.`,
    });
  }
}
```

### Expected Responses

```typescript
// Successful validation
const validation = await resend.validateConnection();
// { ok: true, value: undefined }

// Invalid API key
// { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid API key', statusCode: 401 } }

// Network failure
// { ok: false, error: { code: 'NETWORK_ERROR', message: 'Connection failed' } }
```

## Testing

### Unit Tests

Mock HTTP responses to test:
- Successful sends
- Validation errors (missing fields)
- Rate limiting responses
- Network failures

### Test Doubles

```typescript
export function createMockResendClient(
  overrides?: Partial<ResendClient>
): ResendClient {
  return {
    validateConnection: async () => ({ ok: true, value: undefined }),
    send: async () => ({ ok: true, value: { id: 'test_email_id' } }),
    sendBatch: async (req) => ({
      ok: true,
      value: { data: req.emails.map((_, i) => ({ id: `test_${i}` })) },
    }),
    createWebhook: async () => ({
      ok: true,
      value: { object: 'webhook', id: '550e8400-e29b-41d4-a716-446655440000', signing_secret: 'whsec_test' },
    }),
    getWebhook: async () => ({
      ok: true,
      value: { id: '550e8400-e29b-41d4-a716-446655440000', url: 'https://test.com/webhooks', events: [], createdAt: new Date().toISOString() },
    }),
    listWebhooks: async () => ({ ok: true, value: [] }),
    deleteWebhook: async () => ({ ok: true, value: undefined }),
    listDomains: async () => ({
      ok: true,
      value: [{ id: 'dom_test', name: 'example.com', status: 'verified', createdAt: new Date().toISOString() }],
    }),
    ...overrides,
  };
}
```

## Dependencies

- HTTP client (fetch or similar)
- Result type utilities from `@/lib/result`

## See Also

- [Resend API Research](../../research/resend.md)
- [Webhook Processor Spec](./webhook-processor.md) - Handles Resend webhooks
- [Inngest Functions Spec](./inngest-functions.md) - Orchestrates batch sending via Resend
- [Email Renderer Spec](./email-renderer.md) - Produces HTML passed to the client
- [API Endpoints Spec](../api/endpoints.md) - Connection and send endpoints
- [Data Schema Spec](../data/schema.md) - `resend_connections` table
- [Encryption Spec](../data/encryption.md) - API key stored via Supabase Vault

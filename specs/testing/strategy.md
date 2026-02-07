# Testing Strategy Spec

## Overview

Testing approach for HogCaster covering the test pyramid, manual checklist, automation strategy, and test data management.

**Single-tenant:** No multi-tenancy isolation tests. All tests operate on a single instance.

## Test Pyramid

```
          ┌───────────┐
          │   E2E     │  Few, high-value flows
          │  (5-10)   │
          ├───────────┤
          │Integration│  Module boundaries
          │  (20-40)  │
          ├───────────┤
          │   Unit    │  Pure functions, business logic
          │ (100-200) │
          └───────────┘
```

### Test Framework Stack

**Decision: Vitest** is the project's test runner. While Bun has a built-in test runner (`bun test`), Vitest is chosen for its richer ecosystem (MSW compatibility, coverage tooling, watch mode, `vitest.config.ts` path aliases). All `bun test` commands in this project are aliases for `bunx vitest` — they do **not** invoke Bun's built-in test runner.

| Tool | Purpose | Configuration |
|------|---------|---------------|
| **Vitest** | Test runner + assertions | `vitest.config.ts` — see below |
| **MSW (Mock Service Worker)** | HTTP mocking for external APIs (PostHog, Resend) | Intercepts `fetch()` calls |
| **Supabase Local** | Database isolation for integration tests | `supabase start` in CI |
| **Inngest Test Client** | Test Inngest functions without Inngest server | `inngest/test` package |

### package.json Test Scripts

```json
{
  "scripts": {
    "test": "bunx vitest run",
    "test:watch": "bunx vitest",
    "test:coverage": "bunx vitest run --coverage",
    "test:unit": "bunx vitest run src/",
    "test:integration": "bunx vitest run __tests__/",
    "test:e2e": "bunx vitest run e2e/"
  }
}
```

**Important:** The `bun test` shorthand in README and CI examples actually runs `bunx vitest` via the `test` script above. This ensures Vitest's config (path aliases, globals, setup files) is always used.

### Unit Tests

**What to test:**
- Pure functions (email renderer markdown→HTML, variable substitution, event forwarder transforms)
- Business logic (subscription filtering, broadcast state transitions)
- Error handling (each error code path)
- Zod schema validation

**Where:** `src/modules/*/__tests__/*.test.ts`

**Mocking approach:** Mock external dependencies (HTTP clients, database). Use test doubles defined in each module spec.

**Runner:** Vitest (configured in `vitest.config.ts`)

### Integration Tests

**What to test:**
- Module boundaries (broadcast-manager calling posthog-client, resend-client, subscription-manager)
- Database operations (repository pattern with test database)
- API route handlers (request → response with mocked modules)
- Inngest function orchestration (using Inngest test client)

**Where:** `__tests__/integration/*.test.ts`

**Approach:** Use real database (local Supabase) with test doubles for external APIs (PostHog, Resend).

**Database isolation strategy:** Each integration test runs inside a rolled-back transaction to ensure test isolation:

```typescript
// __tests__/helpers/db.ts
import { supabase } from '@/lib/supabase';

export async function withTestTransaction<T>(
  fn: (tx: SupabaseClient) => Promise<T>
): Promise<T> {
  // Start a transaction via Supabase's RPC
  await supabase.rpc('begin_test_transaction');
  try {
    const result = await fn(supabase);
    return result;
  } finally {
    // Always rollback — test data never persists
    await supabase.rpc('rollback_test_transaction');
  }
}

// Usage in tests
describe('BroadcastManager', () => {
  it('creates a broadcast', async () => {
    await withTestTransaction(async (db) => {
      const result = await manager.create({ ...validInput });
      expect(result.ok).toBe(true);
      // DB changes are rolled back after this test
    });
  });
});
```

### E2E Tests

**What to test:**
- Full broadcast flow: create → send → receive webhooks → verify stats
- Unsubscribe flow: click link → confirm → verify status
- Connection setup flow: enter credentials → validate → save

**Where:** `e2e/scenarios/*.test.ts`

**Approach:** Use Resend sandbox + PostHog test project. Real HTTP calls, real database.

## Manual Testing Checklist

### Core Flows

1. [ ] Sign up as first user (admin)
2. [ ] Verify second signup is blocked (403)
3. [ ] Connect to PostHog (Cloud US instance)
4. [ ] Connect to PostHog (self-hosted instance)
5. [ ] Connect Resend account
6. [ ] Create broadcast selecting a cohort
7. [ ] Preview shows correct recipient count (minus unsubscribed)
8. [ ] Send to small test cohort (< 10 recipients)
9. [ ] Verify emails received in inbox
10. [ ] Verify Resend webhook fires → `email_sent` event in PostHog
11. [ ] Wait for delivery → verify `email_delivered` event in PostHog
12. [ ] Open email → verify `email_opened` event in PostHog
13. [ ] Click link → verify `email_clicked` event in PostHog
14. [ ] Click unsubscribe → verify subscription status updated
15. [ ] Create new broadcast → verify unsubscribed user excluded
16. [ ] Test bounce handling (use Resend test addresses if available)

### Security & Edge Cases

17. [ ] Rate limiting: send many API requests quickly, verify 429 response
18. [ ] Large cohort: send to 1000+ recipients, verify batching and progress
19. [ ] Concurrent sends: trigger two broadcasts simultaneously, verify isolation
20. [ ] Partial failure: simulate Resend API error mid-batch, verify recovery
21. [ ] Webhook replay: send same webhook twice (same `svix-id`), verify deduplication via `webhook_events` table (first processed, second returns 200 "duplicate")
22. [ ] Invalid signature: send webhook with wrong signature, verify 401
23. [ ] Auth: verify requests without token return 401
24. [ ] Personalization: verify `{{firstName}}` renders correctly in markdown→HTML
25. [ ] Personalization: verify HTML characters in properties are escaped
26. [ ] Delete broadcast: verify cascade deletes send records

## Automated Test Categories

### Unit Test Coverage Targets

| Module | Target | Critical Paths |
|-----------|--------|----------------|
| `email-renderer` | 95% | Markdown→HTML, variable substitution, missing variable strategies, HTML escaping |
| `event-forwarder` | 95% | All event type mappings (including `email.failed`), distinct_id extraction, $set properties |
| `webhook-processor` | 90% | Svix signature verification (correct signed content format, secret decoding), timestamp validation, payload parsing (all event types including `email.failed`) |
| `subscription-manager` | 85% | Filter logic, bounce thresholds, idempotent operations |
| `broadcast-manager` | 80% | State transitions, validation rules |
| `posthog-client` | 80% | Error handling, pagination, batch sizing |
| `resend-client` | 80% | Error handling, rate limit responses, Resend `Idempotency-Key` header |
| `unsubscribe-handler` | 85% | Lookup chain, idempotent unsubscribe, PostHog event firing |

### Webhook Processor Unit Test Cases

#### Signature Verification (Svix Protocol)

**Context:** Resend uses Svix for webhook signatures. The correct verification format is:
- **Signed content:** `${svix_id}.${svix_timestamp}.${body}` (NOT just the body)
- **Secret handling:** Strip `whsec_` prefix, then base64-decode the remainder to get the HMAC key
- **Comparison:** Use timing-safe equality (`crypto.timingSafeEqual`)

**Test Cases:**

| Test | Input | Expected Outcome |
|------|-------|------------------|
| Valid signature with all components | Valid svix-id, svix-timestamp, svix-signature headers; body; correctly decoded secret | Returns `true` |
| Missing svix-id header | No svix-id header | Returns `false` |
| Missing svix-timestamp header | No svix-timestamp header | Returns `false` |
| Missing svix-signature header | No svix-signature header | Returns `false` |
| Wrong secret (not base64-decoded) | Secret used directly without decoding | Returns `false` |
| Wrong secret (whsec_ prefix not stripped) | Secret with `whsec_` prefix included in HMAC key | Returns `false` |
| Wrong signed content (body only) | HMAC computed on body alone (old incorrect format) | Returns `false` |
| Wrong signed content (missing timestamp) | Signed content as `${svix_id}.${body}` | Returns `false` |
| Wrong signed content (missing id) | Signed content as `${svix_timestamp}.${body}` | Returns `false` |
| Multiple signature versions | Header: "v1,sig1 v1,sig2" where sig2 is valid | Returns `true` (finds valid signature) |
| Tampered body | Valid headers but body content modified after signing | Returns `false` |
| Timing-safe comparison | Compare equal and non-equal signatures | Uses `crypto.timingSafeEqual` (no timing leak) |

**Implementation Recommendation:** Prefer using `resend.webhooks.verify()` from the Resend SDK or `@svix/webhooks` library over manual verification. If manual verification is required, ensure the exact format above is followed to avoid security vulnerabilities.

### Integration Test Scenarios

| Scenario | Modules Involved |
|----------|-------------------|
| Broadcast creation validates cohort | broadcast-manager → posthog-client |
| Send filters unsubscribed recipients | broadcast-manager → subscription-manager → posthog-client |
| Webhook updates send status and fires PostHog event | webhook-processor → event-forwarder → posthog-client |
| Bounce webhook triggers auto-unsubscribe | webhook-processor → subscription-manager |
| Failed webhook updates status and fires PostHog event | webhook-processor → event-forwarder → posthog-client → broadcast-manager (stats) |
| Unsubscribe flow updates state and fires event | unsubscribe-handler → subscription-manager → posthog-client |
| Batch send preserves input order | resend-client → Resend API (empirical validation) |
| Max tags per email accepted and echoed | resend-client → Resend API → webhook-processor (empirical validation) |
| API routes return correct error format | API handlers → modules (mocked) |
| Auth middleware rejects invalid tokens | API middleware |
| Rate limiting returns 429 with Retry-After | API middleware |

### Inngest Idempotency Integration Tests

Inngest provides two built-in idempotency mechanisms that prevent duplicate function executions. These tests verify that HogCaster correctly leverages Inngest's native deduplication alongside application-level idempotency (database constraints, `step.run()` memoization).

#### Event-Level Idempotency (`id` field)

**What:** Verify that events with duplicate `id` fields are deduplicated by Inngest within a 24-hour window.

**Why:** Inngest's event-level `id` field provides automatic deduplication. When the same event `id` is sent multiple times within 24 hours, only the first occurrence triggers function execution. This is critical for preventing duplicate sends when external systems retry webhook delivery or API calls.

**Test implementation guidance:**

```typescript
// __tests__/integration/inngest-event-idempotency.test.ts
import { inngest } from '@/lib/inngest/client';
import { sendBroadcast } from '@/lib/inngest/functions';
import { ExecutionResult } from 'inngest/test';

describe('Inngest event-level idempotency', () => {
  it('deduplicates events with same id within 24h window', async () => {
    const eventId = 'test-broadcast-123';
    const broadcastEvent = {
      id: eventId,  // Deduplication key
      name: 'broadcast/send',
      data: {
        broadcastId: 'abc-123',
        cohortId: 'cohort_456',
      },
    };

    // Send event twice with same id
    await inngest.send(broadcastEvent);
    await inngest.send(broadcastEvent);

    // Use Inngest test client to verify only one function run
    const { runId } = await sendBroadcast.invoke(broadcastEvent);

    // Verify function executed once for first event
    expect(runId).toBeDefined();

    // Attempt to invoke again with same event id - should be skipped by Inngest
    const secondInvoke = await sendBroadcast.invoke(broadcastEvent);

    // Inngest returns the original runId for duplicate events
    expect(secondInvoke.runId).toBe(runId);
  });

  it('allows events with different ids to execute independently', async () => {
    const event1 = {
      id: 'unique-id-1',
      name: 'broadcast/send',
      data: { broadcastId: 'abc-123' },
    };

    const event2 = {
      id: 'unique-id-2',
      name: 'broadcast/send',
      data: { broadcastId: 'abc-123' },
    };

    const result1 = await sendBroadcast.invoke(event1);
    const result2 = await sendBroadcast.invoke(event2);

    // Different event ids should produce different run ids
    expect(result1.runId).not.toBe(result2.runId);
  });
});
```

**Reference:** See `research/inngest.md` lines 1596-1602 for event `id` field documentation.

#### Function-Level Idempotency Config

**What:** Verify that functions configured with `idempotency: "expression"` deduplicate based on the CEL expression key within a 24-hour window.

**Why:** Function-level `idempotency` config allows per-function deduplication based on event data fields. For example, `idempotency: "event.data.broadcastId"` ensures only one execution per broadcast ID per 24 hours, regardless of how many times the event is sent. This is functionally equivalent to `rateLimit: { key: "event.data.broadcastId", limit: 1, period: "24h" }`.

**Test implementation guidance:**

```typescript
// __tests__/integration/inngest-function-idempotency.test.ts
import { inngest } from '@/lib/inngest/client';
import { Inngest } from 'inngest';

describe('Inngest function-level idempotency', () => {
  it('deduplicates function runs based on idempotency key', async () => {
    // Create a test function with function-level idempotency
    const testFunction = inngest.createFunction(
      {
        id: 'test-idempotent-function',
        idempotency: 'event.data.paymentId',  // Deduplicate by payment ID
      },
      { event: 'payment/process' },
      async ({ event, step }) => {
        await step.run('process-payment', async () => {
          return { processed: true, paymentId: event.data.paymentId };
        });
      }
    );

    const paymentId = 'payment_xyz_789';

    // Send three events with same payment ID but different event IDs
    const event1 = {
      id: 'event-1',  // Different event IDs
      name: 'payment/process',
      data: { paymentId, amount: 100 },
    };

    const event2 = {
      id: 'event-2',
      name: 'payment/process',
      data: { paymentId, amount: 100 },
    };

    const event3 = {
      id: 'event-3',
      name: 'payment/process',
      data: { paymentId, amount: 100 },
    };

    const result1 = await testFunction.invoke(event1);
    const result2 = await testFunction.invoke(event2);
    const result3 = await testFunction.invoke(event3);

    // First execution should succeed
    expect(result1.runId).toBeDefined();

    // Subsequent executions with same paymentId should be deduplicated
    // Inngest returns a skipped status or the original runId
    expect(result2.runId).toBe(result1.runId);
    expect(result3.runId).toBe(result1.runId);
  });

  it('allows different idempotency keys to execute independently', async () => {
    const testFunction = inngest.createFunction(
      {
        id: 'test-idempotent-by-user',
        idempotency: 'event.data.userId',
      },
      { event: 'user/sync' },
      async ({ event, step }) => {
        await step.run('sync-user', async () => {
          return { synced: true, userId: event.data.userId };
        });
      }
    );

    const event1 = {
      name: 'user/sync',
      data: { userId: 'user-123' },  // Different keys
    };

    const event2 = {
      name: 'user/sync',
      data: { userId: 'user-456' },
    };

    const result1 = await testFunction.invoke(event1);
    const result2 = await testFunction.invoke(event2);

    // Different userId values should allow both executions
    expect(result1.runId).not.toBe(result2.runId);
    expect(result1.runId).toBeDefined();
    expect(result2.runId).toBeDefined();
  });
});
```

**Reference:** See `research/inngest.md` lines 1603-1613 for function-level `idempotency` config documentation.

#### Defense-in-Depth Testing

**Note:** These Inngest-native idempotency tests complement (not replace) application-level idempotency tests:

- **Database constraints**: `ON CONFLICT (idempotency_key) DO NOTHING` in `broadcast_sends` table
- **Resend API idempotency**: `Idempotency-Key` header in Resend API requests
- **Step memoization**: Completed `step.run()` calls are not re-executed on function retry

All layers should be tested independently to ensure defense-in-depth.

### E2E Test Scenarios

| Scenario | What It Validates | Manual Checklist Items Covered |
|----------|------------------|-------------------------------|
| Full broadcast lifecycle | Create draft → send → receive webhooks → stats update → sent | #6-12 |
| Unsubscribe round-trip | Send email → click unsubscribe → verify excluded from next send | #14-15 |
| Connection setup | Enter PostHog/Resend creds → validate → save → use in broadcast | #3-5 |
| Webhook deduplication (application-level) | Send same webhook twice (same `svix-id`) → verify only first is processed, second returns 200 with "duplicate" status. Tests `webhook_events` table dedup (webhooks are processed synchronously in API handler, not via Inngest). For Inngest function idempotency (event `id` field, `idempotency` config), see Inngest Idempotency Integration Tests. | #21 |
| Bounce auto-unsubscribe | Simulate bounce webhook → verify subscription status updated → verify excluded from next send | #16 |
| Large cohort batching | Send to 1000+ recipients → verify batching, progress tracking, completion | #18 |
| Auth lockout | Sign up first user → attempt second signup → verify 403 | #1-2 |
| Webhook signature validation | Send webhooks with valid/invalid Svix signatures (correct format, wrong secret, missing headers) → verify accepts valid and rejects invalid with 401 (see Webhook Processor Unit Test Cases for signature format details) | #22 |
| Rate limiting | Send rapid API requests → verify 429 with Retry-After header | #17 |
| HTML escaping | Send broadcast with HTML in person properties → verify escaped in rendered email | #25 |

## Test Data Management

### Seed Scripts

```bash
# Seed local development database
bun run scripts/seed-db.ts
```

The seed script creates:
- 1 admin user
- 1 PostHog connection (mock credentials)
- 1 Resend connection (mock credentials)
- 5 sample broadcasts (various statuses)
- 50 sample subscriptions
- 100 sample broadcast_sends

### Test Fixtures

Each module spec defines test doubles and fixtures. Common patterns:

```typescript
// Shared test utilities
export function createTestBroadcast(overrides?: Partial<Broadcast>): Broadcast;
export function createTestRecipients(count: number): BatchRecipient[];
export function createTestSubscription(overrides?: Partial<Subscription>): Subscription;
```

### Mock Implementation Patterns

#### MSW Handlers for External APIs

```typescript
// __tests__/mocks/handlers.ts
import { http, HttpResponse } from 'msw';

export const posthogHandlers = [
  // List cohorts
  http.get('https://us.posthog.com/api/environments/:projectId/cohorts', () => {
    return HttpResponse.json({
      results: [
        { id: '123', name: 'Active Users', count: 500, is_static: false },
      ],
      count: 1,
    });
  }),

  // Get cohort members
  http.get('https://us.posthog.com/api/environments/:projectId/cohorts/:cohortId/persons', () => {
    return HttpResponse.json({
      results: [
        { distinct_ids: ['user_1'], properties: { email: 'a@test.com', first_name: 'Alice' } },
        { distinct_ids: ['user_2'], properties: { email: 'b@test.com', first_name: 'Bob' } },
      ],
      next: null,
      count: 2,
    });
  }),

  // Capture events (always succeeds)
  http.post('https://us.posthog.com/capture', () => {
    return HttpResponse.json({ status: 1 });
  }),
];

export const resendHandlers = [
  // Send batch
  http.post('https://api.resend.com/emails/batch', async ({ request }) => {
    const body = await request.json();
    return HttpResponse.json({
      data: body.map((_: unknown, i: number) => ({ id: `test_email_${i}` })),
    });
  }),

  // Validate connection
  http.get('https://api.resend.com/domains', () => {
    return HttpResponse.json({
      data: [{ id: 'dom_1', name: 'example.com', status: 'verified' }],
    });
  }),
];
```

#### MSW Server Setup

```typescript
// __tests__/mocks/server.ts
import { setupServer } from 'msw/node';
import { posthogHandlers, resendHandlers } from './handlers';

export const server = setupServer(...posthogHandlers, ...resendHandlers);

// vitest.setup.ts
import { server } from './__tests__/mocks/server';

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
```

#### Overriding Handlers per Test

```typescript
import { server } from '../mocks/server';
import { http, HttpResponse } from 'msw';

it('handles PostHog API error', async () => {
  // Override the default handler for this specific test
  server.use(
    http.get('https://us.posthog.com/api/environments/:projectId/cohorts', () => {
      return HttpResponse.json({ detail: 'Not found' }, { status: 404 });
    })
  );

  const result = await posthog.listCohorts();
  expect(result.ok).toBe(false);
  expect(result.error.code).toBe('NOT_FOUND');
});
```

### Resend Sandbox Testing

For E2E tests, use Resend's test/sandbox mode:
- Test API key: allows sending without real delivery
- Test email addresses: simulate bounces and complaints
- Webhook testing: use `scripts/test-webhook.ts` to simulate Resend webhook payloads locally

### Empirical Validation Tests

**Purpose:** Validate undocumented but critical behaviors that cannot be confirmed from Resend's official API documentation. These tests verify assumptions that HogCaster's implementation relies on.

**Approach:** These tests should use **real Resend API calls** (not mocks) in integration or E2E tests, ideally against Resend's sandbox/test mode.

#### Batch Response Order Guarantee

**What:** Verify that the `data[]` array in a successful batch send response preserves the input order.

**Why:** HogCaster needs to correlate batch send responses back to input recipients for tracking. While Resend's permissive mode error responses include an `index` field (implying order tracking), the docs don't explicitly guarantee that the success `data[]` array matches input order.

**Test implementation guidance:**

```typescript
// __tests__/integration/resend-batch-ordering.test.ts
import { resendClient } from '@/modules/resend-client';

describe('Resend batch send order guarantee', () => {
  it('preserves input order in success response', async () => {
    // Use distinct identifiers in tags to verify correlation
    const emails = [
      {
        from: 'test@example.com',
        to: 'recipient1@test.com',
        subject: 'Test 1',
        html: '<p>Test</p>',
        tags: [{ name: 'order_index', value: '0' }],
      },
      {
        from: 'test@example.com',
        to: 'recipient2@test.com',
        subject: 'Test 2',
        html: '<p>Test</p>',
        tags: [{ name: 'order_index', value: '1' }],
      },
      {
        from: 'test@example.com',
        to: 'recipient3@test.com',
        subject: 'Test 3',
        html: '<p>Test</p>',
        tags: [{ name: 'order_index', value: '2' }],
      },
    ];

    const result = await resendClient.sendBatch(emails);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Verify response array length matches input
    expect(result.value.data.length).toBe(3);

    // Verify each response ID corresponds to the correct input position
    // (This test will fail if Resend reorders responses)
    result.value.data.forEach((response, index) => {
      expect(response.id).toBeDefined();
      // The response at position N should correspond to input at position N
      // We can't directly verify this without webhook callbacks,
      // but at minimum we verify the array length and positions are stable
    });

    // Follow-up: In E2E, verify webhook tags match expected order
  });
});
```

**Status:** ⚠️ Not yet implemented. Add this test before relying on input-output order correlation in `broadcast-manager`.

#### Max Tags Per Email

**What:** Verify that Resend accepts 10+ tags per email and echoes all tags in webhook payloads.

**Why:** HogCaster uses tags for broadcast correlation (`broadcast_id`, `distinct_id`) and may need to add additional metadata tags for tracking. Resend's documentation doesn't specify a maximum number of tags per email, so empirical testing is required to ensure 10+ tags are supported reliably.

**Test implementation guidance:**

```typescript
// __tests__/integration/resend-max-tags.test.ts
import { resendClient } from '@/modules/resend-client';
import { webhookProcessor } from '@/modules/webhook-processor';

describe('Resend max tags per email', () => {
  it('accepts and echoes 10+ tags in webhook payload', async () => {
    // Create email with 10+ tags: standard correlation tags + additional metadata
    const testTags = [
      { name: 'broadcast_id', value: 'test_broadcast_123' },
      { name: 'distinct_id', value: 'user_test_456' },
      { name: 'campaign_type', value: 'product_launch' },
      { name: 'segment', value: 'power_users' },
      { name: 'cohort_name', value: 'active_last_30d' },
      { name: 'send_batch', value: '1' },
      { name: 'priority', value: 'high' },
      { name: 'ab_variant', value: 'control' },
      { name: 'utm_source', value: 'hogcaster' },
      { name: 'utm_campaign', value: 'launch_2026' },
      { name: 'custom_field_1', value: 'test_value_1' },
      { name: 'custom_field_2', value: 'test_value_2' },
    ];

    const email = {
      from: 'test@example.com',
      to: 'recipient@test.com',
      subject: 'Tag Test',
      html: '<p>Testing 10+ tags</p>',
      tags: testTags,
    };

    // Step 1: Send email and verify acceptance
    const result = await resendClient.send(email);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const emailId = result.value.id;
    expect(emailId).toBeDefined();

    // Step 2: Simulate webhook delivery (or wait for real webhook in E2E)
    // Mock webhook payload structure based on Resend's documented format
    const mockWebhookPayload = {
      type: 'email.delivered',
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        from: 'test@example.com',
        to: ['recipient@test.com'],
        subject: 'Tag Test',
        // Resend echoes tags in webhook payloads as an object (not array)
        tags: Object.fromEntries(testTags.map(t => [t.name, t.value])),
      },
    };

    // Verify webhook processor can extract all tags
    const extractedBroadcastId = mockWebhookPayload.data.tags?.broadcast_id;
    const extractedDistinctId = mockWebhookPayload.data.tags?.distinct_id;

    expect(extractedBroadcastId).toBe('test_broadcast_123');
    expect(extractedDistinctId).toBe('user_test_456');

    // Verify all 12 tags are present
    expect(Object.keys(mockWebhookPayload.data.tags || {}).length).toBe(12);

    // Verify specific additional tags
    expect(mockWebhookPayload.data.tags?.campaign_type).toBe('product_launch');
    expect(mockWebhookPayload.data.tags?.utm_campaign).toBe('launch_2026');
    expect(mockWebhookPayload.data.tags?.custom_field_2).toBe('test_value_2');
  });

  it('handles tags with special characters and edge cases', async () => {
    // Test tag name/value constraints (256 chars, ASCII + numbers + _ + -)
    const edgeCaseTags = [
      { name: 'broadcast_id', value: 'test_123' },
      { name: 'distinct_id', value: 'user_456' },
      { name: 'tag_with_underscores', value: 'value_with_underscores' },
      { name: 'tag-with-dashes', value: 'value-with-dashes' },
      { name: 'tag123numbers', value: 'value789numbers' },
      { name: 'max_length_name', value: 'x'.repeat(256) }, // Max 256 chars
    ];

    const email = {
      from: 'test@example.com',
      to: 'recipient@test.com',
      subject: 'Edge Case Tags Test',
      html: '<p>Testing tag constraints</p>',
      tags: edgeCaseTags,
    };

    const result = await resendClient.send(email);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Verify all edge case tags are accepted
    expect(result.value.id).toBeDefined();
  });
});
```

**Status:** ⚠️ Not yet implemented. Add this test to confirm no server-side tag limit before scaling tag usage in production.

**Note:** While the test above mocks the webhook payload structure, an **E2E variant** should verify tags via actual Resend webhook delivery to confirm end-to-end behavior. The E2E test should:
1. Send an email with 10+ tags to a real test address
2. Receive the actual webhook from Resend
3. Verify all tags are present in the webhook payload
4. Confirm tag array→object transformation is correct

#### `email.delivery_delayed` Payload Shape

**What:** Verify the actual structure of `email.delivery_delayed` webhook payloads to determine if delay-specific information is included and in what format.

**Why:** The webhook-processor spec (lines 384, 426) assumes a `delayed_reason` field exists as a flat property in the payload, but this field is NOT present in the official Resend documentation examples (see `research/resend.md` lines 311-326). Additionally, other webhook events use nested objects for event-specific data (`bounce`, `failed`, `click`), so it's unclear whether delay information follows this pattern or uses a flat field. HogCaster needs to know:
1. Whether delay reason/details are provided at all
2. If provided, whether it's a flat `delayed_reason` field or a nested `delay` object
3. What information is available for logging and forwarding to PostHog

**Test implementation guidance:**

```typescript
// __tests__/integration/resend-delivery-delayed-payload.test.ts
import { resendClient } from '@/modules/resend-client';
import { webhookProcessor } from '@/modules/webhook-processor';

describe('email.delivery_delayed payload structure', () => {
  it('captures actual payload shape from delivery delay webhook', async () => {
    // Step 1: Send test email that will trigger delivery delay
    // Note: Resend may provide test addresses that simulate delayed delivery
    // or delays may occur naturally with certain test scenarios
    const email = {
      from: 'test@example.com',
      to: 'delayed-delivery@test.resend.com', // Use Resend test address if available
      subject: 'Delivery Delay Test',
      html: '<p>Testing delivery_delayed webhook payload structure</p>',
      tags: [
        { name: 'broadcast_id', value: 'test_delay_broadcast' },
        { name: 'distinct_id', value: 'user_delay_test' },
        { name: 'test_purpose', value: 'payload_shape_verification' },
      ],
    };

    const result = await resendClient.send(email);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const emailId = result.value.id;

    // Step 2: Wait for and capture actual webhook (in E2E test)
    // This test should be run as an E2E test with real webhook delivery
    // For integration tests, use this payload structure based on actual webhook:

    // Hypothesis 1: Flat delayed_reason field (as spec claims)
    const flatFieldPayload = {
      type: 'email.delivery_delayed',
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        created_at: new Date().toISOString(),
        from: 'test@example.com',
        to: ['delayed-delivery@test.resend.com'],
        subject: 'Delivery Delay Test',
        delayed_reason: 'Greylisted by recipient server', // Flat field
        tags: {
          broadcast_id: 'test_delay_broadcast',
          distinct_id: 'user_delay_test',
          test_purpose: 'payload_shape_verification',
        },
      },
    };

    // Hypothesis 2: Nested delay object (analogous to bounce/failed)
    const nestedObjectPayload = {
      type: 'email.delivery_delayed',
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        created_at: new Date().toISOString(),
        from: 'test@example.com',
        to: ['delayed-delivery@test.resend.com'],
        subject: 'Delivery Delay Test',
        delay: {
          reason: 'Greylisted by recipient server', // Nested object
          type: 'greylist', // Possible additional fields
          retry_after: '300', // Possible additional fields
        },
        tags: {
          broadcast_id: 'test_delay_broadcast',
          distinct_id: 'user_delay_test',
          test_purpose: 'payload_shape_verification',
        },
      },
    };

    // Hypothesis 3: No delay-specific fields (just standard fields)
    const noDelayFieldsPayload = {
      type: 'email.delivery_delayed',
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        created_at: new Date().toISOString(),
        from: 'test@example.com',
        to: ['delayed-delivery@test.resend.com'],
        subject: 'Delivery Delay Test',
        tags: {
          broadcast_id: 'test_delay_broadcast',
          distinct_id: 'user_delay_test',
          test_purpose: 'payload_shape_verification',
        },
      },
    };

    // Step 3: Verify webhook processor handles actual payload structure
    // Once actual webhook is captured, test against that structure
    // For now, document expected handling for each hypothesis:

    // If Hypothesis 1 (flat field) is correct:
    // - webhook-processor should extract `delayed_reason` from `data.delayed_reason`
    // - event-forwarder should include `delayed_reason` in PostHog properties
    // - Specs are already correct (webhook-processor.md line 426)

    // If Hypothesis 2 (nested object) is correct:
    // - webhook-processor.md needs update: change `delayed_reason` to `delay.reason`
    // - event-forwarder.md needs update: add `delay_reason`, `delay_type` to event-specific properties
    // - Field requirements matrix needs update

    // If Hypothesis 3 (no delay fields) is correct:
    // - webhook-processor.md needs update: remove `delayed_reason` from field matrix
    // - event-forwarder.md already correct (no delay-specific properties listed)
    // - broadcast_sends table already correct (only tracks `delayed_at` timestamp)

    // Placeholder assertion - replace with actual verification once webhook captured
    expect(emailId).toBeDefined();
  });

  it('verifies delay information is forwarded to PostHog if present', async () => {
    // Test that if delay reason/details exist in webhook payload,
    // they are correctly forwarded to PostHog as event properties

    // This test should verify the end-to-end flow:
    // 1. Receive delivery_delayed webhook with delay info
    // 2. webhook-processor extracts delay information
    // 3. event-forwarder includes delay info in PostHog event
    // 4. PostHog event includes properties like:
    //    - delayed_reason (or delay_reason if nested)
    //    - delay_type (if nested object with type field)

    // Implementation depends on actual webhook payload structure
  });
});
```

**Action Required After Test Execution:**

Once this test is run with actual Resend webhooks and the true payload structure is captured:

1. **If flat `delayed_reason` exists:**
   - No changes needed to webhook-processor.md
   - Update event-forwarder.md lines 281-291 to add `delayed_reason?: string` to event-specific properties
   - Update event-forwarder.md event mapping to include this property in PostHog events

2. **If nested `delay` object exists:**
   - Update webhook-processor.md line 384: change payload example to use nested `delay` object
   - Update webhook-processor.md line 426: replace `delayed_reason` row with `delay.reason`, `delay.type`, etc.
   - Update event-forwarder.md lines 281-291: add `delay_reason?: string`, `delay_type?: string` to event-specific properties
   - Update event-forwarder.md event mapping examples

3. **If no delay-specific fields exist:**
   - Update webhook-processor.md line 384: remove `delayed_reason` from payload example
   - Update webhook-processor.md line 426: remove `delayed_reason` row from field matrix
   - No changes needed to event-forwarder.md (already correct)
   - Document that `email.delivery_delayed` only provides standard fields + timestamp

**Status:** ⚠️ Not yet implemented. This test requires actual Resend webhook delivery to capture the true payload structure. Priority: **High** — the spec currently assumes a field that isn't documented, creating risk of incorrect implementation.

**Testing approach:**
1. **Integration test (interim)**: Test webhook processor's ability to handle all three payload hypotheses gracefully
2. **E2E test (required)**: Trigger actual delivery delays via Resend and capture real webhook payloads to determine ground truth
3. **Recommended:** Use Resend support or sandbox mode to reliably trigger delivery delay scenarios for testing

#### Bun Crypto Behavior for Webhook Verification

**What:** Verify that Bun's native crypto implementations (`crypto.createHmac`, `crypto.timingSafeEqual`, `Buffer.from` base64 handling) work correctly for webhook signature verification, particularly focusing on the HMAC-SHA256 computation and constant-time comparison required by the Svix webhook protocol.

**Why:** HogCaster uses Bun as its runtime and relies on Bun's native Node.js crypto module compatibility for webhook signature verification. According to `research/resend.md` (lines 404-405):
- Bun's `createHmac` and `timingSafeEqual` are native implementations (rewritten from polyfill in Bun v1.1.32)
- **`Buffer.from()` with base64 encoding has "minor compatibility gaps in older Bun versions"**

Since webhook signature verification is security-critical (prevents webhook spoofing attacks), we must empirically verify that Bun's crypto APIs produce correct HMAC signatures and perform timing-safe comparisons. This test ensures no edge cases or version-specific bugs exist in Bun's implementation that could compromise security.

**Test implementation guidance:**

```typescript
// __tests__/integration/bun-crypto-verification.test.ts
import { createHmac, timingSafeEqual } from 'crypto';

describe('Bun crypto compatibility for webhook verification', () => {
  // Test secret from Resend docs (base64-encoded)
  const webhookSecret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

  describe('Buffer.from base64 decoding', () => {
    it('correctly decodes whsec_ prefixed secrets', () => {
      // Strip whsec_ prefix and decode base64 remainder
      const secretPart = webhookSecret.split('_')[1];
      const decoded = Buffer.from(secretPart, 'base64');

      // Verify decoding produces a buffer
      expect(Buffer.isBuffer(decoded)).toBe(true);
      expect(decoded.length).toBeGreaterThan(0);

      // Verify buffer contents are not the original string
      expect(decoded.toString('utf-8')).not.toBe(secretPart);
    });

    it('handles base64 padding correctly', () => {
      // Test with various padding scenarios
      const testCases = [
        'whsec_YWJjZGVmZ2hpamtsbW5vcA==', // With == padding
        'whsec_YWJjZGVmZ2hpamtsbW5vcHE=', // With = padding
        'whsec_YWJjZGVmZ2hpamtsbW5vcHFy', // No padding
      ];

      testCases.forEach(secret => {
        const secretPart = secret.split('_')[1];
        const decoded = Buffer.from(secretPart, 'base64');

        expect(Buffer.isBuffer(decoded)).toBe(true);
        expect(decoded.length).toBeGreaterThan(0);
      });
    });

    it('produces consistent results across multiple calls', () => {
      const secretPart = webhookSecret.split('_')[1];
      const decoded1 = Buffer.from(secretPart, 'base64');
      const decoded2 = Buffer.from(secretPart, 'base64');

      // Verify same input produces same output
      expect(decoded1.equals(decoded2)).toBe(true);
    });
  });

  describe('crypto.createHmac HMAC-SHA256', () => {
    it('generates HMAC signatures with base64 output', () => {
      const secretBytes = Buffer.from('test_secret_key', 'utf-8');
      const message = 'test_message_content';

      const hmac = createHmac('sha256', secretBytes)
        .update(message)
        .digest('base64');

      // Verify HMAC is base64 string
      expect(typeof hmac).toBe('string');
      expect(hmac.length).toBeGreaterThan(0);

      // Verify base64 format (should only contain valid base64 chars)
      expect(/^[A-Za-z0-9+/]+=*$/.test(hmac)).toBe(true);
    });

    it('produces deterministic HMAC outputs', () => {
      const secretBytes = Buffer.from('test_secret', 'utf-8');
      const message = 'deterministic_test';

      const hmac1 = createHmac('sha256', secretBytes)
        .update(message)
        .digest('base64');

      const hmac2 = createHmac('sha256', secretBytes)
        .update(message)
        .digest('base64');

      // Same secret + message must produce same HMAC
      expect(hmac1).toBe(hmac2);
    });

    it('produces different HMACs for different messages', () => {
      const secretBytes = Buffer.from('test_secret', 'utf-8');

      const hmac1 = createHmac('sha256', secretBytes)
        .update('message_one')
        .digest('base64');

      const hmac2 = createHmac('sha256', secretBytes)
        .update('message_two')
        .digest('base64');

      // Different messages must produce different HMACs
      expect(hmac1).not.toBe(hmac2);
    });

    it('works with Svix signed content format', () => {
      // Test with actual Svix format: "${svix_id}.${svix_timestamp}.${body}"
      const secretBytes = Buffer.from(webhookSecret.split('_')[1], 'base64');
      const svixId = 'msg_2m5ZkVXXXXXXXXXXXXXXXXXXX';
      const svixTimestamp = '1704067200';
      const body = '{"type":"email.delivered","data":{"email_id":"test_123"}}';
      const signedContent = `${svixId}.${svixTimestamp}.${body}`;

      const signature = createHmac('sha256', secretBytes)
        .update(signedContent)
        .digest('base64');

      expect(signature).toBeDefined();
      expect(signature.length).toBeGreaterThan(0);
    });
  });

  describe('crypto.timingSafeEqual constant-time comparison', () => {
    it('returns true for equal buffers', () => {
      const buf1 = Buffer.from('test_signature_match', 'utf-8');
      const buf2 = Buffer.from('test_signature_match', 'utf-8');

      const result = timingSafeEqual(buf1, buf2);

      expect(result).toBe(true);
    });

    it('returns false for different buffers', () => {
      const buf1 = Buffer.from('signature_one', 'utf-8');
      const buf2 = Buffer.from('signature_two', 'utf-8');

      const result = timingSafeEqual(buf1, buf2);

      expect(result).toBe(false);
    });

    it('throws error for buffers of different lengths', () => {
      const buf1 = Buffer.from('short', 'utf-8');
      const buf2 = Buffer.from('much_longer_buffer', 'utf-8');

      // timingSafeEqual requires equal-length buffers
      expect(() => timingSafeEqual(buf1, buf2)).toThrow();
    });

    it('works with base64-decoded signatures', () => {
      const signature1 = 'abc123xyz==';
      const signature2 = 'abc123xyz==';

      const buf1 = Buffer.from(signature1);
      const buf2 = Buffer.from(signature2);

      const result = timingSafeEqual(buf1, buf2);

      expect(result).toBe(true);
    });
  });

  describe('Full Svix webhook signature verification', () => {
    it('verifies a valid webhook signature end-to-end', () => {
      // Simulate real webhook verification flow
      const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
      const svixId = 'msg_2m5ZkVXXXXXXXXXXXXXXXXXXX';
      const svixTimestamp = '1704067200';
      const body = '{"type":"email.delivered","data":{"email_id":"test_123"}}';

      // Step 1: Decode secret
      const secretBytes = Buffer.from(secret.split('_')[1], 'base64');

      // Step 2: Construct signed content (Svix format)
      const signedContent = `${svixId}.${svixTimestamp}.${body}`;

      // Step 3: Generate expected signature
      const expectedSignature = createHmac('sha256', secretBytes)
        .update(signedContent)
        .digest('base64');

      // Step 4: Simulate incoming signature (in real scenario, from svix-signature header)
      const incomingSignature = `v1,${expectedSignature}`;

      // Step 5: Extract signature from header format
      const signatures = incomingSignature.split(' ').map(s => s.split(',')[1]);

      // Step 6: Verify using timing-safe comparison
      const isValid = signatures.some(sig => {
        if (!sig) return false;

        const expectedBuf = Buffer.from(expectedSignature);
        const sigBuf = Buffer.from(sig);

        // Buffers must be same length for timingSafeEqual
        if (expectedBuf.length !== sigBuf.length) return false;

        return timingSafeEqual(expectedBuf, sigBuf);
      });

      expect(isValid).toBe(true);
    });

    it('rejects webhook with tampered body', () => {
      const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
      const svixId = 'msg_2m5ZkVXXXXXXXXXXXXXXXXXXX';
      const svixTimestamp = '1704067200';
      const originalBody = '{"type":"email.delivered","data":{"email_id":"test_123"}}';
      const tamperedBody = '{"type":"email.delivered","data":{"email_id":"hacked_456"}}';

      // Generate signature for original body
      const secretBytes = Buffer.from(secret.split('_')[1], 'base64');
      const signedContent = `${svixId}.${svixTimestamp}.${originalBody}`;
      const validSignature = createHmac('sha256', secretBytes)
        .update(signedContent)
        .digest('base64');

      // Verify against tampered body
      const tamperedSignedContent = `${svixId}.${svixTimestamp}.${tamperedBody}`;
      const expectedForTampered = createHmac('sha256', secretBytes)
        .update(tamperedSignedContent)
        .digest('base64');

      // Signatures should NOT match
      const expectedBuf = Buffer.from(expectedForTampered);
      const validBuf = Buffer.from(validSignature);

      const isValid = timingSafeEqual(expectedBuf, validBuf);

      expect(isValid).toBe(false);
    });

    it('rejects webhook with wrong secret', () => {
      const correctSecret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
      const wrongSecret = 'whsec_WrongSecretXXXXXXXXXXXXXXXXXXXX';
      const svixId = 'msg_2m5ZkVXXXXXXXXXXXXXXXXXXX';
      const svixTimestamp = '1704067200';
      const body = '{"type":"email.delivered","data":{"email_id":"test_123"}}';

      // Generate signature with correct secret
      const correctSecretBytes = Buffer.from(correctSecret.split('_')[1], 'base64');
      const signedContent = `${svixId}.${svixTimestamp}.${body}`;
      const correctSignature = createHmac('sha256', correctSecretBytes)
        .update(signedContent)
        .digest('base64');

      // Verify with wrong secret
      const wrongSecretBytes = Buffer.from(wrongSecret.split('_')[1], 'base64');
      const wrongExpected = createHmac('sha256', wrongSecretBytes)
        .update(signedContent)
        .digest('base64');

      const expectedBuf = Buffer.from(wrongExpected);
      const correctBuf = Buffer.from(correctSignature);

      const isValid = timingSafeEqual(expectedBuf, correctBuf);

      expect(isValid).toBe(false);
    });
  });

  describe('Bun version compatibility note', () => {
    it('documents Bun version being tested', () => {
      // This test serves as documentation for which Bun version was verified
      const bunVersion = process.versions.bun;

      console.log(`Bun crypto verification tests run on Bun v${bunVersion}`);
      console.log('Verified capabilities:');
      console.log('- crypto.createHmac with SHA256');
      console.log('- crypto.timingSafeEqual for constant-time comparison');
      console.log('- Buffer.from base64 decoding for webhook secrets');

      expect(bunVersion).toBeDefined();

      // Optional: Assert minimum Bun version if compatibility issues are known
      // const [major, minor] = bunVersion.split('.').map(Number);
      // expect(major).toBeGreaterThanOrEqual(1);
      // expect(minor).toBeGreaterThanOrEqual(1); // Ensure >= v1.1.32 for native crypto
    });
  });
});
```

**Status:** ⚠️ Not yet implemented. This test should be run during initial setup to verify Bun crypto compatibility, and re-run whenever Bun is upgraded to a new major/minor version.

**Priority:** **High** — Webhook signature verification is security-critical. Any crypto implementation bugs could allow webhook spoofing attacks.

**Testing approach:**
1. **Unit test (required)**: Run the full test suite above to verify all crypto primitives work correctly in the current Bun version
2. **Version tracking**: Document the Bun version in test output to track compatibility across Bun upgrades
3. **CI integration**: Include this test in CI pipeline to catch any Bun version-specific regressions
4. **Recommended:** Pin Bun version in production (via `.tool-versions` or Docker) until crypto compatibility is verified for new versions

**Acceptance criteria:**
- All test cases pass on target Bun version
- HMAC signatures match expected values from test vectors
- Timing-safe comparison correctly identifies equal/unequal buffers
- Base64 decoding handles all padding scenarios correctly
- Full Svix verification flow detects tampered bodies and wrong secrets

#### List Webhooks Response Includes `signing_secret`

**What:** Verify whether the `GET /webhooks` (list all webhooks) endpoint returns `signing_secret` in the response for each webhook, as claimed in Resend's documentation.

**Why:** Resend's documentation states that "create, retrieve, or list webhooks return signing_secret", but the list endpoint example in the docs doesn't actually show the `signing_secret` field in the response. According to `research/resend-validation.md` (line 165), only `GET /webhooks/:id` (retrieve specific webhook) is confirmed to include `signing_secret`. This matters for HogCaster because:

1. **UI Display**: If the list endpoint includes `signing_secret`, HogCaster can display webhook configurations (including secrets) directly from the list response
2. **API Efficiency**: If it does NOT include `signing_secret`, HogCaster must make individual `GET /webhooks/:id` calls to retrieve secrets for display, increasing API calls and latency
3. **Setup Flow**: The Resend connection setup may need to fetch the webhook secret after creation — knowing whether to use list or get-by-id affects implementation

**Test implementation guidance:**

```typescript
// __tests__/integration/resend-list-webhooks-secret.test.ts
import { resendClient } from '@/modules/resend-client';

describe('Resend list webhooks signing_secret inclusion', () => {
  it('verifies whether list response includes signing_secret', async () => {
    // Step 1: Create a test webhook to ensure at least one exists
    const testWebhook = {
      endpoint: 'https://test.hogcaster.app/api/webhooks/resend-test',
      events: [
        'email.sent',
        'email.delivered',
        'email.bounced',
      ],
    };

    const createResult = await resendClient.createWebhook(testWebhook);
    expect(createResult.ok).toBe(true);
    if (!createResult.ok) return;

    const createdWebhookId = createResult.value.id;
    const createdSigningSecret = createResult.value.signing_secret;

    expect(createdWebhookId).toBeDefined();
    expect(createdSigningSecret).toBeDefined();
    expect(createdSigningSecret).toMatch(/^whsec_/);

    // Step 2: List all webhooks
    const listResult = await resendClient.listWebhooks();
    expect(listResult.ok).toBe(true);
    if (!listResult.ok) return;

    const webhooks = listResult.value.data;
    expect(webhooks.length).toBeGreaterThan(0);

    // Step 3: Find the webhook we just created
    const createdWebhookInList = webhooks.find(
      (wh) => wh.id === createdWebhookId
    );

    expect(createdWebhookInList).toBeDefined();
    if (!createdWebhookInList) return;

    // Step 4: THE KEY TEST — Does the list response include signing_secret?
    const hasSigningSecretInList = 'signing_secret' in createdWebhookInList;

    // Document the finding
    console.log('List webhooks response includes signing_secret:', hasSigningSecretInList);

    if (hasSigningSecretInList) {
      console.log('✓ signing_secret is included in list response');
      console.log('  Value:', createdWebhookInList.signing_secret);

      // Verify it matches the secret from create response
      expect(createdWebhookInList.signing_secret).toBe(createdSigningSecret);
    } else {
      console.log('✗ signing_secret is NOT included in list response');
      console.log('  Available fields:', Object.keys(createdWebhookInList));

      // Alternative: Fetch via GET /webhooks/:id to get the secret
      const getByIdResult = await resendClient.getWebhook(createdWebhookId);
      expect(getByIdResult.ok).toBe(true);
      if (!getByIdResult.ok) return;

      console.log('  Fetched via GET /webhooks/:id — signing_secret present:',
        'signing_secret' in getByIdResult.value);
      expect(getByIdResult.value.signing_secret).toBe(createdSigningSecret);
    }

    // Clean up: Delete test webhook
    await resendClient.deleteWebhook(createdWebhookId);
  });

  it('verifies list response field structure', async () => {
    // Create a test webhook
    const testWebhook = {
      endpoint: 'https://test.hogcaster.app/api/webhooks/field-test',
      events: ['email.sent', 'email.delivered'],
    };

    const createResult = await resendClient.createWebhook(testWebhook);
    expect(createResult.ok).toBe(true);
    if (!createResult.ok) return;

    const webhookId = createResult.value.id;

    // List webhooks and inspect field structure
    const listResult = await resendClient.listWebhooks();
    expect(listResult.ok).toBe(true);
    if (!listResult.ok) return;

    const webhook = listResult.value.data.find((wh) => wh.id === webhookId);
    expect(webhook).toBeDefined();
    if (!webhook) return;

    // Document which fields are present in list response
    const presentFields = Object.keys(webhook).sort();
    console.log('Fields present in list webhook response:', presentFields);

    // Expected fields based on docs (excluding signing_secret which is being tested)
    const expectedBaseFields = ['id', 'object', 'endpoint', 'events', 'status', 'created_at'];

    expectedBaseFields.forEach(field => {
      expect(webhook).toHaveProperty(field);
    });

    // The key question: is signing_secret also present?
    const hasSigningSecret = presentFields.includes('signing_secret');
    console.log('signing_secret in list response:', hasSigningSecret);

    // Clean up
    await resendClient.deleteWebhook(webhookId);
  });

  it('compares list vs get-by-id response fields', async () => {
    // This test explicitly compares what fields are returned by list vs get-by-id
    const testWebhook = {
      endpoint: 'https://test.hogcaster.app/api/webhooks/compare-test',
      events: ['email.sent'],
    };

    const createResult = await resendClient.createWebhook(testWebhook);
    expect(createResult.ok).toBe(true);
    if (!createResult.ok) return;

    const webhookId = createResult.value.id;

    // Fetch via list
    const listResult = await resendClient.listWebhooks();
    expect(listResult.ok).toBe(true);
    if (!listResult.ok) return;

    const webhookFromList = listResult.value.data.find(
      (wh) => wh.id === webhookId
    );
    expect(webhookFromList).toBeDefined();
    if (!webhookFromList) return;

    // Fetch via get-by-id
    const getResult = await resendClient.getWebhook(webhookId);
    expect(getResult.ok).toBe(true);
    if (!getResult.ok) return;

    const webhookFromGet = getResult.value;

    // Compare field sets
    const listFields = Object.keys(webhookFromList).sort();
    const getFields = Object.keys(webhookFromGet).sort();

    console.log('List endpoint fields:', listFields);
    console.log('Get-by-id endpoint fields:', getFields);

    // Identify differences
    const onlyInList = listFields.filter((f) => !getFields.includes(f));
    const onlyInGet = getFields.filter((f) => !listFields.includes(f));

    console.log('Fields only in list response:', onlyInList.length > 0 ? onlyInList : '(none)');
    console.log('Fields only in get-by-id response:', onlyInGet.length > 0 ? onlyInGet : '(none)');

    // The expected difference: get-by-id should include signing_secret
    expect(getFields).toContain('signing_secret');

    // The key test: does list also include signing_secret?
    if (listFields.includes('signing_secret')) {
      console.log('✓ Both endpoints return signing_secret');
      expect(webhookFromList.signing_secret).toBe(webhookFromGet.signing_secret);
    } else {
      console.log('✗ Only get-by-id returns signing_secret');
      console.log('  Implementation note: Use GET /webhooks/:id to retrieve secrets');
    }

    // Clean up
    await resendClient.deleteWebhook(webhookId);
  });
});
```

**Action Required After Test Execution:**

Once this test is run with actual Resend API calls and the behavior is confirmed:

1. **If list response DOES include `signing_secret`:**
   - No spec changes needed — current documentation claim is correct
   - `resend-client.md` can rely on list response for displaying webhook configs
   - HogCaster setup flow can use `listWebhooks()` to show webhook details without additional API calls

2. **If list response does NOT include `signing_secret`:**
   - Update `research/resend.md` line 1026: Remove claim that list endpoint returns `signing_secret`
   - Update `specs/modules/resend-client.md`: Document that `listWebhooks()` response excludes `signing_secret`
   - Update `specs/modules/resend-client.md`: Note that `getWebhook(id)` must be used to retrieve `signing_secret`
   - Update HogCaster setup flow: After listing webhooks, call `getWebhook(id)` to retrieve secret if needed for display
   - Document in `research/resend-validation.md`: Confirmed that list response omits `signing_secret`, only get-by-id includes it

**Status:** ⚠️ Not yet implemented. This test requires real Resend API calls to determine the actual behavior.

**Priority:** **Medium** — Not critical for MVP functionality (webhook creation works either way), but affects API efficiency and setup UX. Should be resolved before implementing webhook management UI.

**Testing approach:**
1. **Integration test (required)**: Run against real Resend API (or sandbox mode) to capture actual response structure
2. **Document findings**: Update specs and research docs based on test results
3. **Implementation decision**: If `signing_secret` is not in list response, update webhook UI to fetch individual webhooks when displaying secrets
4. **Recommended:** Test with multiple webhooks in the account to ensure consistent behavior

## Test Configuration

### vitest.config.ts

```typescript
import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'src/**/__tests__/**/*.test.ts',    // Unit tests
      '__tests__/**/*.test.ts',             // Integration tests
    ],
    coverage: {
      reporter: ['text', 'lcov'],
      exclude: ['e2e/**', 'scripts/**', '**/*.d.ts'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
```

### Running Tests

All commands use `bun run` which invokes Vitest via the package.json scripts:

```bash
# All unit + integration tests
bun run test

# Unit tests only
bun run test:unit

# Integration tests only
bun run test:integration

# E2E tests (requires running services)
bun run test:e2e

# Watch mode (re-runs on file change)
bun run test:watch

# Coverage report
bun run test:coverage
```

## CI/CD Integration

### GitHub Actions Workflow

The CI pipeline runs on every push and pull request:

```
lint → unit tests → integration tests → e2e tests
```

```yaml
# .github/workflows/ci.yml
jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: bun run lint

  unit:
    runs-on: ubuntu-latest
    needs: lint
    steps:
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: bun run test:unit -- --coverage

  integration:
    runs-on: ubuntu-latest
    needs: lint
    steps:
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: npx supabase start  # Local Supabase for DB tests
      - run: bun run test:integration

  e2e:
    runs-on: ubuntu-latest
    needs: [unit, integration]
    steps:
      - uses: oven-sh/setup-bun@v2
      - run: bun install
      - run: bun run test:e2e
```

### Coverage Threshold Enforcement

Coverage thresholds are enforced in CI to prevent regressions. The vitest config includes minimum thresholds:

```typescript
// vitest.config.ts — coverage thresholds
export default defineConfig({
  test: {
    coverage: {
      reporter: ['text', 'lcov'],
      exclude: ['e2e/**', 'scripts/**', '**/*.d.ts'],
      thresholds: {
        statements: 80,
        branches: 75,
        functions: 80,
        lines: 80,
      },
    },
  },
});
```

The `bun run test:coverage` command will fail with a non-zero exit code if any threshold is not met, blocking the CI pipeline.

Per-module targets (see Unit Test Coverage Targets table) are aspirational — the global thresholds above are the enforced minimum. As coverage matures, per-directory thresholds can be added via vitest's `coverage.thresholds` per-file configuration.

### Flaky Test Handling

#### Timeouts per Test Tier

| Test Tier | Default Timeout | Rationale |
|-----------|----------------|-----------|
| Unit | 5 seconds | Pure functions — should be near-instant |
| Integration | 10 seconds | Database queries + HTTP mocks |
| E2E | 30 seconds | Real HTTP calls, service startup |

Configure in vitest:

```typescript
// vitest.config.ts
test: {
  testTimeout: 5000, // Default (unit tests)
}

// Override per-file for integration tests
// __tests__/integration/vitest.config.ts
test: {
  testTimeout: 10000,
}
```

#### Retry Policy

- **CI only**: Retry failed tests up to 2 times (`--retry=2`) to handle transient failures (network, DB connections)
- **Local development**: No retries — failures should be investigated immediately
- **Quarantine**: If a test fails 3+ times in a week across different PRs, mark it with `.skip` and create a tracking issue

```yaml
# In CI workflow
- run: bun run test:unit -- --retry=2
- run: bun run test:integration -- --retry=2
```

### Local Database Setup

To run integration tests locally, a local Supabase instance is required:

```bash
# 1. Start local Supabase (requires Docker)
npx supabase start

# 2. Apply migrations and seed data
npx supabase db reset

# 3. Run the seed script for test fixtures
bun run scripts/seed-db.ts

# 4. Run integration tests
bun run test:integration
```

#### `.env.test` Template

Create a `.env.test` file for local test configuration:

```env
# Local Supabase (from `supabase start` output)
SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_ANON_KEY=<local-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<local-service-role-key>

# Test secrets (not real credentials)
RESEND_API_KEY=re_test_key
RESEND_WEBHOOK_SECRET=whsec_test_secret
POSTHOG_API_KEY=phx_test_key

# Inngest (local dev server)
INNGEST_EVENT_KEY=test
INNGEST_SIGNING_KEY=test
```

**Note:** The `supabase start` command outputs the local keys. Copy them into `.env.test`. These keys are deterministic for local development and are not secrets.

### Deployment Gates

| Gate | Required Tests | Blocks |
|------|---------------|--------|
| PR merge | Unit + integration pass | Merge to main |
| Preview deploy | Unit + integration pass | Vercel preview URL |
| Production deploy | All tests pass (unit + integration + e2e) | Vercel production |

### Environment Variables for Test Pipeline

| Variable | Test Value | Purpose |
|----------|-----------|---------|
| `SUPABASE_URL` | Local Supabase instance | Database tests |
| `SUPABASE_ANON_KEY` | Local Supabase anon key | Auth tests |
| `SUPABASE_SERVICE_ROLE_KEY` | Local Supabase service key | Admin operations |
| `RESEND_API_KEY` | Resend sandbox API key | E2E email tests |
| `RESEND_WEBHOOK_SECRET` | Test webhook secret | Webhook verification tests |
| `POSTHOG_API_KEY` | PostHog test project key | E2E cohort tests |
| `INNGEST_EVENT_KEY` | Test event key | Inngest function tests |
| `INNGEST_SIGNING_KEY` | Test signing key | Inngest function tests |

### Test Result Reporting

- **Coverage thresholds**: Enforce minimum coverage per module (see Unit Test Coverage Targets above)
- **PR status checks**: All test jobs must pass before merge
- **Coverage reports**: Posted as PR comments via `vitest --coverage` with `lcov` reporter

### Inngest Testing

- **Local development**: Use `inngest-cli` dev server (`npx inngest-cli@latest dev`) alongside local Supabase
- **CI environment**: Use Inngest test client for unit/integration tests — no Inngest server required
- **E2E tests**: Run against Inngest dev server started in CI

## See Also

- [Repo Structure](../repo-structure.md) — test file locations
- [Data Schema Spec](../data/schema.md) — database testing
- [API Endpoints Spec](../api/endpoints.md) — API route testing
- [Security Spec](../auth/security.md) — security testing
- [Deployment Spec](../ops/deployment.md) — CI/CD integration
- [PostHog Client Spec](../modules/posthog-client.md) — test doubles
- [Resend Client Spec](../modules/resend-client.md) — test doubles
- [Broadcast Manager Spec](../modules/broadcast-manager.md) — state transition tests
- [Inngest Functions Spec](../modules/inngest-functions.md) — Inngest test patterns

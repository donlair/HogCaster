# Subscription Manager Spec

## Overview

The subscription manager module tracks email subscription state for persons. It handles:
- Checking if a person is subscribed
- Processing unsubscribe requests
- Automatic unsubscription from bounces/complaints
- Subscription analytics

**Single-tenant:** No org scoping. All subscriptions belong to the single instance.

## Public Interface

### Types

```typescript
// Subscription status enum — matches README
export type SubscriptionStatus = 'subscribed' | 'unsubscribed' | 'bounced' | 'soft_bounced' | 'complained';

// Subscription state
export interface Subscription {
  id: string;
  posthogDistinctId: string;
  email: string;
  status: SubscriptionStatus;
  unsubscribedAt?: Date;
  bouncedAt?: Date;
  softBouncedAt?: Date;
  complainedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// Bulk check result
export interface SubscriptionStatusResult {
  posthogDistinctId: string;
  status: SubscriptionStatus;
}

// Analytics
export interface SubscriptionStats {
  totalSubscribed: number;
  totalUnsubscribed: number;
  totalBounced: number;
  totalSoftBounced: number;
  totalComplained: number;
}

// Filter options
export interface FilterOptions {
  cohortMembers: Array<{ posthogDistinctId: string; email?: string }>;
}

export interface FilterResult {
  subscribed: Array<{ posthogDistinctId: string; email: string }>;
  excluded: Array<{ posthogDistinctId: string; email?: string; status: SubscriptionStatus | 'no_email' }>;
}
```

### Error Types

```typescript
export type SubscriptionErrorCode =
  | 'PERSON_NOT_FOUND'    // No subscription record for person
  | 'ALREADY_SUBSCRIBED'  // Already subscribed (no-op)
  | 'ALREADY_UNSUBSCRIBED'// Already unsubscribed (no-op)
  | 'DATABASE_ERROR';     // Storage failure

export interface SubscriptionError {
  code: SubscriptionErrorCode;
  message: string;
  posthogDistinctId?: string;
}
```

### Manager Interface

```typescript
export interface SubscriptionManager {
  // Check single subscription
  isSubscribed(posthogDistinctId: string): Promise<Result<boolean, SubscriptionError>>;

  // Check multiple subscriptions
  getSubscriptionStatuses(
    posthogDistinctIds: string[]
  ): Promise<Result<SubscriptionStatusResult[], SubscriptionError>>;

  // Filter cohort members by subscription status
  filterSubscribed(
    options: FilterOptions
  ): Promise<Result<FilterResult, SubscriptionError>>;

  // Unsubscribe a person
  unsubscribe(
    posthogDistinctId: string,
    reason: 'user_request' | 'admin'
  ): Promise<Result<Subscription, SubscriptionError>>;

  // Resubscribe a person (admin action)
  resubscribe(
    posthogDistinctId: string
  ): Promise<Result<Subscription, SubscriptionError>>;

  // Get subscription for a person
  getSubscription(
    posthogDistinctId: string
  ): Promise<Result<Subscription | null, SubscriptionError>>;

  // Ensure subscription record exists (called when sending first email)
  ensureSubscription(
    posthogDistinctId: string,
    email: string
  ): Promise<Result<Subscription, SubscriptionError>>;

  // List subscriptions with pagination, status filter, and email search
  listSubscriptions(options?: {
    status?: SubscriptionStatus;
    emailSearch?: string;
    limit?: number;   // default 20, max 100
    offset?: number;
  }): Promise<Result<{ subscriptions: Subscription[]; total: number }, SubscriptionError>>;

  // Analytics
  getStats(): Promise<Result<SubscriptionStats, SubscriptionError>>;

  // Process bounce/complaint event
  processDeliveryEvent(
    posthogDistinctId: string,
    eventType: 'hard_bounce' | 'soft_bounce' | 'complaint'
  ): Promise<Result<void, SubscriptionError>>;
}
```

### Factory Function

```typescript
export interface SubscriptionManagerDeps {
  db: Database;
}

export function createSubscriptionManager(
  deps: SubscriptionManagerDeps
): SubscriptionManager;
```

## Webhook Event Type Mapping

The webhook processor calls `processDeliveryEvent()` with mapped event types. The mapping from Resend webhook events:

| Resend Webhook Event | Resend `bounce.type` | `processDeliveryEvent` Argument |
|---------------------|---------------------|-------------------------------|
| `email.bounced` | `Permanent` | `'hard_bounce'` |
| `email.bounced` | `Temporary`, `Undetermined` | `'soft_bounce'` |
| `email.complained` | n/a | `'complaint'` |

## `filterSubscribed()` Call Site

The `filterSubscribed()` method is called in the **send-broadcast Inngest function**, after fetching cohort members and before batching for send:

**Prerequisite:** The PostHog client must be authenticated with an API key having both `cohort:read` and `person:read` scopes, as `getAllCohortMembers()` fetches full person details including properties.

```
posthog.getAllCohortMembers(cohortId)
  → subscriptions.filterSubscribed(members)    ← HERE
  → subscriptions.ensureSubscription() per new recipient
  → chunkArray(subscribed, 100)
  → fan-out to send-batch events
```

See [Integration Spec](../integration/module-wiring.md#broadcast-send-full-dispatch-chain) for the full flow.

## Usage Examples

### Filtering Recipients

```typescript
import { createSubscriptionManager } from '@/modules/subscription-manager';

const subscriptions = createSubscriptionManager({ db });

// Before sending broadcast
const cohortMembers = await posthog.getCohortMembers(cohortId);

const filterResult = await subscriptions.filterSubscribed({
  cohortMembers: cohortMembers.map(p => ({
    posthogDistinctId: p.distinctId,
    email: p.properties.email as string | undefined,
  })),
});

if (!filterResult.ok) {
  throw new Error('Failed to filter subscriptions');
}

const { subscribed, excluded } = filterResult.value;
console.log(`Sending to ${subscribed.length}, skipping ${excluded.length}`);
```

### Processing Bounce

```typescript
// In webhook handler
if (event.type === 'email.bounced') {
  const bounceType = event.data.bounceType === 'hard' ? 'hard_bounce' : 'soft_bounce';

  await subscriptions.processDeliveryEvent(
    event.distinctId,
    bounceType
  );
}
```

### Manual Unsubscribe

```typescript
// User clicks unsubscribe link
const result = await subscriptions.unsubscribe(posthogDistinctId, 'user_request');
```

## Subscription Logic

### Initial State

When a person is first added to a cohort and receives an email:
1. `ensureSubscription` creates a record with `status: 'subscribed'`
2. Future emails check this record

### Automatic Status Updates

| Event | New Status | Action |
|-------|-----------|--------|
| Hard bounce | `bounced` | Immediate, permanent — prevents future sends |
| Soft bounce (3+ in 7 days) | `soft_bounced` | Track count; temporarily suppress after threshold |
| Complaint | `complained` | Immediate, prevents future sends |
| User unsubscribe | `unsubscribed` | User-initiated opt-out |

### Status Precedence

When multiple events occur for the same subscription, the higher-precedence status wins. A subscription should never transition from a higher-precedence status to a lower one (except via admin override):

```
complained > bounced > soft_bounced > unsubscribed > subscribed
```

| Priority | Status | Terminal? | Notes |
|----------|--------|-----------|-------|
| 1 (highest) | `complained` | Yes | Spam complaint — only admin override can change |
| 2 | `bounced` | Yes | Hard bounce — email address is permanently invalid |
| 3 | `soft_bounced` | No | Temporary — auto-recovers after 7-day window |
| 4 | `unsubscribed` | No | User-initiated — can resubscribe |
| 5 (lowest) | `subscribed` | No | Active and eligible for sends |

**Rule:** When processing a delivery event, only update the status if the new status has equal or higher precedence than the current status. For example, if a subscription is already `complained`, a subsequent `hard_bounce` event should not downgrade it to `bounced`.

### Status Transition Timestamps

Each terminal/significant status has a corresponding timestamp column:

| Status Transition | Timestamp Column | Set When |
|-------------------|-----------------|----------|
| → `unsubscribed` | `unsubscribed_at` | User clicks unsubscribe or admin action |
| → `bounced` | `bounced_at` | Hard bounce received from Resend webhook |
| → `soft_bounced` | `soft_bounced_at` | Soft bounce threshold (3 in 7 days) reached |
| → `complained` | `complained_at` | Spam complaint received from Resend webhook |

These timestamps are set alongside the status change and are never cleared (even if admin overrides the status). They provide an audit trail of when the event occurred.

### Email Normalization in Lookups

All email lookups in `filterSubscribed` and `ensureSubscription` normalize emails before querying. The repository layer applies `toLowerCase().trim()` to ensure case-insensitive matching:

```typescript
// Repository-layer normalization pattern
function normalizeEmail(email: string): string {
  return email.toLowerCase().trim();
}

// Applied in all email-based lookups
async findByEmail(email: string): Promise<Subscription | null> {
  const normalized = normalizeEmail(email);
  return db.from('hogcaster_subscriptions').select().eq('email', normalized).single();
}

// Applied when creating new subscriptions
async ensureSubscription(posthogDistinctId: string, email: string) {
  const normalized = normalizeEmail(email);
  // upsert with normalized email...
}
```

See [Data Schema Spec](../data/schema.md#email-normalization) for the canonical normalization rule.

### Email Uniqueness with Multiple distinct_ids

The `UNIQUE(email)` constraint means one subscription per email address. If `ensureSubscription()` encounters an existing email with a different `posthog_distinct_id`, it updates the `posthog_distinct_id` to the latest value (last-write-wins). This handles the case where a PostHog person's distinct_id changes over time. The email address is the stable identifier for subscriptions.

### Filtering Logic

When filtering cohort members for a broadcast, exclude any subscription with a non-sendable status OR missing email:

```typescript
// Exclude missing emails, unsubscribed, bounced, soft_bounced (if still in window), and complained
const eligible = cohortMembers.filter(m => {
  if (!m.email) return false; // Missing email — not eligible

  const sub = subscriptionMap.get(m.email);
  if (!sub || sub.status === 'subscribed') return true;

  // soft_bounced auto-recovers: if no new bounces within the 7-day window, treat as subscribed
  // Lazy status reset: if the 7-day window has expired with no new bounces,
  // reset the record to 'subscribed' and clear soft_bounced_at inline
  // before returning the eligible list.
  if (sub.status === 'soft_bounced') {
    const windowExpired = daysSince(sub.updatedAt) >= SOFT_BOUNCE_WINDOW_DAYS;
    if (windowExpired) {
      await db.subscriptions.update(sub.id, {
        status: 'subscribed',
        soft_bounced_at: null,
      });
    }
    return windowExpired; // eligible if window has expired
  }

  return false; // bounced, complained, unsubscribed — not eligible
});
```

### Resubscription Rules

| Status | Can Resubscribe? | Notes |
|--------|-----------------|-------|
| `unsubscribed` | Yes | User-initiated opt-out; can opt back in |
| `bounced` | No | Permanent hard bounce — email address is invalid |
| `soft_bounced` | Yes | Temporary; auto-recovers when no new bounces within 7-day window |
| `complained` | No | Requires admin override (spam complaint) |

### Soft Bounce Recovery

The `soft_bounced` status is temporary, unlike `bounced` which is permanent:

**Important:** 3 soft bounces within 7 days sets the status to `soft_bounced`, NOT `bounced`. The `bounced` status is reserved exclusively for hard bounces (permanent delivery failures). This distinction matters because `soft_bounced` is temporary and auto-recovers, while `bounced` is permanent.

1. When a subscription reaches the soft bounce threshold (3 soft bounces in 7 days), status is set to `soft_bounced`
2. The `filterSubscribed` method checks whether the 7-day window has expired since the last bounce
3. If the window has expired with no new bounces, the person is treated as eligible for sending
4. On the next successful send or when explicitly checked, the status can be reset to `subscribed`
5. If new soft bounces occur during recovery, the window resets

### Soft Bounce Threshold

The soft bounce threshold determines when a subscription transitions from `subscribed` to `soft_bounced`:

```typescript
const SOFT_BOUNCE_THRESHOLD = 3;    // Number of soft bounces within the window
const SOFT_BOUNCE_WINDOW_DAYS = 7;  // Rolling window for counting bounces
```

**Behavior:**
1. Each `soft_bounce` event from the webhook processor records a row in the `hogcaster_soft_bounces` table
2. On each new soft bounce, count recent bounces within the 7-day window for that subscription
3. If the count reaches 3, set the subscription status to `soft_bounced` and set `soft_bounced_at` to the current timestamp
4. The `soft_bounced` status is temporary — `filterSubscribed()` checks if the window has expired since the last bounce. If 7 days have passed with no new bounces, the person is treated as eligible
5. If new soft bounces occur during recovery, the window resets

### Soft Bounce Tracking

Track soft bounces with individual records in the `hogcaster_soft_bounces` table:

```typescript
const SOFT_BOUNCE_THRESHOLD = 3;
const SOFT_BOUNCE_WINDOW_DAYS = 7;
```

## Database Schema

The canonical schema for all tables is defined in [Data Schema Spec](../data/schema.md). Key fields used by the subscription manager:

- **`hogcaster_subscriptions`** table: `posthog_distinct_id`, `email`, `status`, `unsubscribed_at`, `bounced_at`, `soft_bounced_at`, `complained_at`, `updated_at`
- **`hogcaster_soft_bounces`** table: `posthog_distinct_id`, `bounced_at`

See [Data Schema Spec — hogcaster_subscriptions](../data/schema.md#hogcaster_subscriptions) and [Data Schema Spec — hogcaster_soft_bounces](../data/schema.md#hogcaster_soft_bounces) for full column definitions, indexes, and constraints.

## Implementation Notes

### Repository Pattern

Database access is encapsulated in a repository:

```typescript
export interface SubscriptionRepository {
  findByPosthogDistinctId(posthogDistinctId: string): Promise<Subscription | null>;
  findByPosthogDistinctIds(posthogDistinctIds: string[]): Promise<Subscription[]>;
  findByEmail(email: string): Promise<Subscription | null>;
  create(sub: Omit<Subscription, 'id'>): Promise<Subscription>;
  update(posthogDistinctId: string, data: Partial<Subscription>): Promise<Subscription>;
  getSoftBounceCount(posthogDistinctId: string, windowDays: number): Promise<number>;
  addSoftBounce(posthogDistinctId: string): Promise<void>;
}
```

### Bulk Operations

For filtering large cohorts, use efficient bulk queries:

```typescript
// Single bulk query instead of N individual checks
const statuses = await getSubscriptionStatuses(persons.map(p => p.id));
```

### Concurrency Handling

Simultaneous webhook events for the same email address (e.g., a bounce and a complaint arriving at the same time) are handled safely:

1. **Database-level atomicity**: Each `processDeliveryEvent()` call runs within the webhook's transaction
2. **Status precedence**: If both a bounce and complaint arrive simultaneously, whichever commits first wins. Both `bounced` and `complained` are terminal states that prevent future sends, so the outcome is correct either way
3. **Idempotent updates**: Processing the same event type twice for the same email is a no-op (status is already set)

### Idempotency

Operations should be idempotent:
- Unsubscribing an already unsubscribed person: no-op, return success
- Creating subscription that exists: return existing record

## Testing

### Unit Tests

```typescript
describe('filterSubscribed', () => {
  it('filters out unsubscribed persons', async () => {
    const result = await manager.filterSubscribed({
      cohortMembers: [
        { posthogDistinctId: 'sub1', email: 'a@x.com' },
        { posthogDistinctId: 'unsub1', email: 'b@x.com' },
      ],
    });

    expect(result.value.subscribed).toHaveLength(1);
    expect(result.value.excluded).toHaveLength(1);
  });
});

describe('processDeliveryEvent', () => {
  it('marks as bounced on hard bounce', async () => {
    await manager.processDeliveryEvent('person1', 'hard_bounce');
    const sub = await manager.getSubscription('person1');
    expect(sub.value.status).toBe('bounced');
  });

  it('marks as complained on complaint', async () => {
    await manager.processDeliveryEvent('person1', 'complaint');
    const sub = await manager.getSubscription('person1');
    expect(sub.value.status).toBe('complained');
  });

  it('tracks soft bounces until threshold', async () => {
    await manager.processDeliveryEvent('person1', 'soft_bounce');
    await manager.processDeliveryEvent('person1', 'soft_bounce');
    let sub = await manager.getSubscription('person1');
    expect(sub.value.status).toBe('subscribed');

    // Third soft bounce triggers soft_bounced status (NOT 'bounced' — that's for hard bounces only)
    await manager.processDeliveryEvent('person1', 'soft_bounce');
    sub = await manager.getSubscription('person1');
    expect(sub.value.status).toBe('soft_bounced');
  });
});
```

### Test Doubles

```typescript
export function createMockSubscriptionManager(
  overrides?: Partial<SubscriptionManager>
): SubscriptionManager {
  return {
    isSubscribed: async () => ({ ok: true, value: true }),
    getSubscriptionStatuses: async (ids) => ({
      ok: true,
      value: ids.map(id => ({ posthogDistinctId: id, status: 'subscribed' as const })),
    }),
    filterSubscribed: async (opts) => ({
      ok: true,
      value: { subscribed: opts.cohortMembers, excluded: [] },
    }),
    unsubscribe: async () => ({ ok: true, value: {} as Subscription }),
    resubscribe: async () => ({ ok: true, value: {} as Subscription }),
    getSubscription: async () => ({ ok: true, value: null }),
    ensureSubscription: async () => ({ ok: true, value: {} as Subscription }),
    getStats: async () => ({ ok: true, value: { totalSubscribed: 0, totalUnsubscribed: 0, totalBounced: 0, totalComplained: 0 } }),
    processDeliveryEvent: async () => ({ ok: true, value: undefined }),
    ...overrides,
  };
}
```

## Dependencies

- Database client
- Result type utilities from `@/lib/result`

## See Also

- [Webhook Processor Spec](./webhook-processor.md) - Triggers delivery events
- [Broadcast Manager Spec](./broadcast-manager.md) - Uses subscription filtering
- [Data Schema Spec](../data/schema.md) - Subscriptions and soft_bounces tables
- [API Endpoints Spec](../api/endpoints.md) - Subscription endpoints

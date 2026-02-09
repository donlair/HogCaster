# Broadcast Manager Spec

## Overview

The broadcast manager module orchestrates email broadcasts. It handles:
- Creating and managing broadcasts
- Scheduling sends via Inngest
- Coordinating modules during send
- Tracking send progress and results

**Single-tenant:** No org scoping. All broadcasts belong to the single instance.

## Public Interface

### Types

```typescript
// Broadcast entity
export interface Broadcast {
  id: string;
  name: string;
  cohortId: string;
  cohortName?: string;
  subject: string;
  bodyMarkdown: string;
  bodyText?: string;
  fromEmail: string;
  fromName?: string;
  replyTo?: string;
  status: BroadcastStatus;
  scheduledFor?: Date;
  sentAt?: Date;
  totalRecipients: number;
  batchesCompleted: number;
  totalBatches: number;
  error?: string;
  stats: BroadcastStats;
  createdAt: Date;
  updatedAt: Date;
}

// v1.0 statuses
export type BroadcastStatus =
  | 'draft'         // Being edited
  | 'sending'       // Currently sending
  | 'sent'          // All sends finished
  | 'failed'        // Fatal error occurred
  // v1.1 statuses (deferred)
  | 'scheduled'     // v1.1: Scheduled for future send
  | 'paused';       // v1.1: Manually paused

export interface BroadcastStats {
  totalRecipients: number;
  sent: number;
  delivered: number;
  opened: number;
  clicked: number;
  bounced: number;
  complained: number;
  failed: number;
  skipped: number;
}

// Create input
export interface CreateBroadcastInput {
  name: string;
  cohortId: string;
  subject: string;
  bodyMarkdown: string;
  bodyText?: string;
  fromEmail?: string;   // Optional — defaults from resend_connections.from_email
  fromName?: string;    // Optional — defaults from resend_connections.from_name
  replyTo?: string;
  scheduledFor?: Date; // v1.1: If not provided, send immediately
}
// Defaulting: If fromEmail is not provided, fetch from resend_connections table.
// If no Resend connection exists, return error: "No Resend connection configured.
// Please complete setup before creating a broadcast."

// Update input
export interface UpdateBroadcastInput {
  name?: string;
  subject?: string;
  bodyMarkdown?: string;
  bodyText?: string;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
  scheduledFor?: Date; // v1.1
}

// Send result for individual recipient
export interface SendResult {
  posthogDistinctId: string;
  email: string;
  emailId?: string; // Resend email ID
  status: 'sent' | 'skipped' | 'failed';
  error?: string;
  skippedReason?: 'unsubscribed' | 'no_email' | 'invalid_email';
}

// Broadcast send progress
export interface SendProgress {
  broadcastId: string;
  status: BroadcastStatus;
  total: number;
  processed: number;
  sent: number;
  skipped: number;
  failed: number;
  currentBatch: number;
  totalBatches: number;
}
```

### Error Types

```typescript
export type BroadcastErrorCode =
  | 'NOT_FOUND'           // Broadcast doesn't exist
  | 'INVALID_STATE'       // Can't perform action in current state
  | 'COHORT_NOT_FOUND'    // PostHog cohort doesn't exist
  | 'COHORT_EMPTY'        // No members in cohort
  | 'TEMPLATE_ERROR'      // Invalid template syntax
  | 'SCHEDULE_ERROR'      // Scheduling failed
  | 'SEND_ERROR'          // Send operation failed
  | 'DATABASE_ERROR';     // Storage failure

export interface BroadcastError {
  code: BroadcastErrorCode;
  message: string;
  broadcastId?: string;
}
```

### Manager Interface

```typescript
export interface BroadcastManager {
  // CRUD
  create(input: CreateBroadcastInput): Promise<Result<Broadcast, BroadcastError>>;
  get(id: string): Promise<Result<Broadcast, BroadcastError>>;
  update(id: string, input: UpdateBroadcastInput): Promise<Result<Broadcast, BroadcastError>>;
  delete(id: string): Promise<Result<void, BroadcastError>>;
  list(options?: ListOptions): Promise<Result<Broadcast[], BroadcastError>>;

  // Scheduling (v1.1)
  schedule(id: string, at: Date): Promise<Result<Broadcast, BroadcastError>>;   // v1.1
  unschedule(id: string): Promise<Result<Broadcast, BroadcastError>>;           // v1.1

  // Sending
  sendNow(id: string): Promise<Result<Broadcast, BroadcastError>>;
  pause(id: string): Promise<Result<Broadcast, BroadcastError>>;                // v1.1
  resume(id: string): Promise<Result<Broadcast, BroadcastError>>;               // v1.1

  // Progress
  getProgress(id: string): Promise<Result<SendProgress, BroadcastError>>;

  // Recipient estimation
  estimateRecipientCount(broadcastId: string): Promise<Result<number, BroadcastError>>;

  // Stats update (called by webhook processor)
  recordDeliveryEvent(
    broadcastId: string,
    eventType: 'delivered' | 'opened' | 'clicked' | 'bounced' | 'complained' | 'failed'
  ): Promise<Result<void, BroadcastError>>;
}
```

### Factory Function

```typescript
export interface BroadcastManagerDeps {
  db: Database;
  posthog: PostHogClient;
  resend: ResendClient;
  subscriptions: SubscriptionManager;
  renderer: EmailRenderer;
  inngest: InngestClient;
}

export function createBroadcastManager(
  deps: BroadcastManagerDeps
): BroadcastManager;
```

## Usage Examples

### Creating a Broadcast

```typescript
import { createBroadcastManager } from '@/modules/broadcast-manager';

const broadcasts = createBroadcastManager({
  db,
  posthog,
  resend,
  subscriptions,
  renderer,
  inngest,
});

const result = await broadcasts.create({
  name: 'January Newsletter',
  cohortId: 'cohort_abc',
  subject: 'Your January Update',
  bodyMarkdown: '# Hello {{firstName}}!\n\n...',
  fromEmail: 'news@example.com',
  fromName: 'Example News',
  scheduledFor: new Date('2024-01-15T09:00:00Z'),
});

if (result.ok) {
  console.log('Created broadcast:', result.value.id);
}
```

### Sending Immediately

```typescript
const result = await broadcasts.sendNow('bc_123');

if (!result.ok) {
  if (result.error.code === 'COHORT_EMPTY') {
    console.log('No recipients in cohort');
  } else {
    console.error('Send failed:', result.error.message);
  }
  return;
}

console.log('Broadcast sending:', result.value.status);
```

### Monitoring Progress

```typescript
const progress = await broadcasts.getProgress('bc_123');

if (progress.ok) {
  const p = progress.value;
  console.log(`Progress: ${p.processed}/${p.total}`);
  console.log(`Sent: ${p.sent}, Skipped: ${p.skipped}, Failed: ${p.failed}`);
  console.log(`Batch ${p.currentBatch}/${p.totalBatches}`);
}
```

## State Machine

### v1.0 State Machine

```
    ┌─────────┐
    │  draft  │
    └────┬────┘
         │
         ▼
    ┌──────────┐
    │ sending  │
    └────┬─────┘
         │
    ┌────┴────┐
    │         │
    ▼         ▼
┌────────┐ ┌────────┐
│  sent  │ │ failed │
└────────┘ └────────┘
```

| From | To | Trigger |
|------|----|---------|
| draft | sending | `sendNow()` |
| sending | sent | All recipients processed |
| sending | failed | Fatal error |

### v1.1 State Machine (Deferred)

> **v1.1** — The full state machine below adds scheduling, pause, and resume capabilities.

```
                    ┌─────────┐
                    │  draft  │
                    └────┬────┘
                         │
           ┌─────────────┼─────────────┐
           │             │             │
           ▼             ▼             │
    ┌───────────┐  ┌──────────┐       │
    │ scheduled │  │ sending  │◀──────┘
    └─────┬─────┘  └────┬─────┘
          │             │
          │        ┌────┴────┐
          │        │         │
          │        ▼         ▼
          │   ┌────────┐ ┌────────┐
          └──▶│ paused │ │ failed │
              └────┬───┘ └────────┘
                   │
                   ▼
              ┌────────┐
              │  sent  │
              └────────┘
```

| From | To | Trigger |
|------|----|---------|
| draft | scheduled | `schedule()` *(v1.1)* |
| draft | sending | `sendNow()` |
| scheduled | draft | `unschedule()` *(v1.1)* |
| scheduled | sending | Scheduled time reached *(v1.1)* |
| sending | paused | `pause()` *(v1.1)* |
| sending | sent | All recipients processed |
| sending | failed | Fatal error |
| paused | sending | `resume()` *(v1.1)* |

## Send Flow

### 1. Initiate Send

```typescript
async function initiateSend(broadcastId: string) {
  // 1. Validate broadcast state
  const broadcast = await db.broadcasts.get(broadcastId);
  if (broadcast.status !== 'draft' && broadcast.status !== 'scheduled') {
    return err({ code: 'INVALID_STATE' });
  }

  // 2. Validate cohort exists and has members
  const cohort = await posthog.getCohort(broadcast.cohortId);
  if (!cohort.ok) {
    return err({ code: 'COHORT_NOT_FOUND' });
  }

  // 3. Update status to sending
  await db.broadcasts.update(broadcastId, {
    status: 'sending',
  });

  // 4. Trigger Inngest function
  await inngest.send({
    id: `broadcast-send-${broadcastId}`,  // 24h event dedup
    name: 'broadcast/send',
    data: { broadcastId },
  });

  return ok(broadcast);
}
```

### 2. Inngest Function (Fan-out)

```typescript
export const sendBroadcast = inngest.createFunction(
  {
    id: 'send-broadcast',
    idempotency: 'event.data.broadcastId',  // 24h dedup per broadcast
    concurrency: { limit: 1, key: 'event.data.broadcastId', scope: 'fn' },
  },
  { event: 'broadcast/send' },
  async ({ event, step }) => {
    const { broadcastId } = event.data;

    // Load broadcast
    const broadcast = await step.run('load-broadcast', async () => {
      return db.broadcasts.get(broadcastId);
    });

    // Get all cohort members
    const members = await step.run('get-cohort-members', async () => {
      const result = [];
      for await (const batch of posthog.getAllCohortMembers(broadcast.cohortId)) {
        if (batch.ok) result.push(...batch.value);
      }
      return result;
    });
    // LIMIT: step.run() return data is capped at 4MB by Inngest.
    // Each cohort member is ~200-500 bytes (distinctId + email + properties).
    // At 500 bytes/member, 4MB supports ~8,000 members per step return.
    // For larger cohorts, the step will fail. See inngest-functions.md
    // "Inngest System Limits" for mitigation strategies.

    // Filter subscribed
    const { subscribed, excluded } = await step.run('filter-subscribed', async () => {
      return subscriptions.filterSubscribed({
        cohortMembers: members.map(m => ({
          posthogDistinctId: m.distinctId,
          email: m.properties.email as string | undefined,
        })),
      });
    });

    // Record excluded recipients as skipped
    await step.run('record-skipped', async () => {
      for (const item of excluded) {
        await db.broadcastSends.create({
          broadcast_id: broadcastId,
          posthog_distinct_id: item.posthogDistinctId,
          email: item.email || 'unknown',
          status: 'skipped',
          skipped_reason: item.status === 'no_email' ? 'no_email' : 'unsubscribed',
        });
      }
      await db.broadcasts.incrementStats(broadcastId, {
        skipped: excluded.length,
      });
    });

    // Update total count
    await step.run('update-total', async () => {
      await db.broadcasts.update(broadcastId, {
        total_recipients: subscribed.length,
      });
    });

    // Fan-out to batch sends
    const batches = chunkArray(subscribed, 100);

    // Record total batches for atomic completion tracking
    await step.run('set-total-batches', async () => {
      await db.broadcasts.update(broadcastId, {
        total_batches: batches.length,
        batches_completed: 0,
      });
    });

    // LIMIT: step.sendEvent() supports max 5,000 events per call (512KB payload limit).
    // With BATCH_SIZE=100, one call supports up to 500,000 recipients.
    // For larger cohorts, chunk into multiple step.sendEvent() calls.
    // See inngest-functions.md "Fan-out Limits" for details.
    //
    // NOTE: This uses step.sendEvent() fan-out, NOT parallel step.run() execution.
    // If parallel step.run() with Promise.all() is ever introduced in this function,
    // add `optimizeParallelism: true` to the function config for TypeScript efficiency.
    // See inngest-functions.md "Parallel Step Execution" for details.
    const MAX_EVENTS_PER_SEND = 5_000;
    const batchEvents = batches.map((batch, index) => ({
      id: `broadcast-send-batch-${broadcastId}-${index}`,  // 24h event dedup
      name: 'broadcast/send-batch' as const,
      data: {
        broadcastId,
        batchIndex: index,
        totalBatches: batches.length,
        recipients: batch,
      },
    }));

    const eventChunks = chunkArray(batchEvents, MAX_EVENTS_PER_SEND);
    for (let i = 0; i < eventChunks.length; i++) {
      await step.sendEvent(`fan-out-batches-${i}`, eventChunks[i]);
    }

    // NOTE: Completion is detected by the LAST batch using an atomic counter.
    // Each send-batch function increments batches_completed; the last one
    // to increment detects batches_completed >= total_batches and sets
    // the broadcast status to 'sent'. See Broadcast Completion Detection below.
  }
);
```

**State size consideration:** The `send-broadcast` function accumulates state across steps. The `members` array (from `get-cohort-members`) is the largest contributor. Inngest caps total function run state at 32MB. With the 4MB per-step limit already constraining `get-cohort-members`, the 32MB total state limit is unlikely to be hit in practice, but should be monitored for very large broadcasts with many fan-out chunks.

### 3. Send Batch

```typescript
async function sendBatch(
  broadcast: Broadcast,
  recipients: Array<{ posthogDistinctId: string; email: string }>,
  batchIndex: number,
  totalBatches: number
) {
  // Convert markdown to HTML once per batch
  const baseHtml = renderer.markdownToHtml(broadcast.bodyMarkdown);

  const emails = recipients.map(r => {
    // Render template with person properties
    const rendered = renderer.renderTemplate(
      baseHtml,
      { email: r.email, ...r.properties }
    );

    return {
      from: { email: broadcast.fromEmail, name: broadcast.fromName },
      to: r.email,
      subject: broadcast.subject,
      html: rendered.html,
      text: rendered.text,
      tags: [
        { name: 'broadcast_id', value: broadcast.id },
        { name: 'distinct_id', value: r.posthogDistinctId },
      ],
      headers: {
        // X-Entity-Ref-ID prevents Gmail from threading unrelated broadcast emails
        'X-Entity-Ref-ID': `${broadcast.id}-${r.posthogDistinctId}`,
      },
    };
  });

  // Send via Resend batch API
  // Idempotency-Key (HTTP request header) prevents duplicate sends on retry
  const result = await resend.sendBatch({
    emails,
    idempotencyKey: `${broadcast.id}-batch-${batchIndex}`,
  });

  // Correlation Strategy: We rely on the Resend Batch API's support for tags.
  // By attaching `broadcast_id` and `distinct_id` as tags to each email in the batch,
  // we ensure these values appear in subsequent webhook events, allowing stateless correlation.

  // Update progress
  await db.broadcasts.incrementStats(broadcast.id, {
    sent: result.ok ? emails.length : 0,
  });

  // Capture PostHog events
  await posthog.captureBatch({
    events: emails.map((e, i) => ({
      distinctId: recipients[i].posthogDistinctId,
      event: 'email_sent',
      properties: {
        broadcast_id: broadcast.id,
        email_id: result.ok ? result.value.data[i].id : null,
      },
    })),
  });
}
```

## Database Schema

### Broadcasts Table

```sql
CREATE TABLE hogcaster_broadcasts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  cohort_id TEXT NOT NULL,
  cohort_name VARCHAR(255),
  subject VARCHAR(255) NOT NULL,
  body_markdown TEXT NOT NULL,
  body_text TEXT,
  from_email VARCHAR(255) NOT NULL,
  from_name VARCHAR(255),
  reply_to VARCHAR(255),
  status VARCHAR(50) NOT NULL DEFAULT 'draft', -- v1.0: draft, sending, sent, failed; v1.1 adds: scheduled, paused
  scheduled_for TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  total_recipients INTEGER DEFAULT 0,
  batches_completed INTEGER DEFAULT 0,  -- tracks Inngest batch progress
  total_batches INTEGER DEFAULT 0,       -- total batches for current send
  error TEXT,                            -- error message if send failed
  stats_sent INTEGER DEFAULT 0,
  stats_delivered INTEGER DEFAULT 0,
  stats_opened INTEGER DEFAULT 0,
  stats_clicked INTEGER DEFAULT 0,
  stats_bounced INTEGER DEFAULT 0,
  stats_complained INTEGER DEFAULT 0,
  stats_failed INTEGER DEFAULT 0,
  stats_skipped INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_broadcasts_status ON hogcaster_broadcasts(status);
CREATE INDEX idx_broadcasts_scheduled_for ON hogcaster_broadcasts(scheduled_for);
```

## Implementation Notes

### Atomic State Transition (Double-Send Prevention)

The `sendNow()` method must use an **atomic conditional update** to prevent double-sends when two requests arrive simultaneously:

```sql
-- Atomic: only transitions if currently in 'draft' status
UPDATE hogcaster_broadcasts
SET status = 'sending', updated_at = now()
WHERE id = $1 AND status = 'draft'
RETURNING *;
```

```typescript
async function sendNow(broadcastId: string): Promise<Result<Broadcast, BroadcastError>> {
  // Atomic state transition — returns null if broadcast wasn't in 'draft'
  const updated = await db.query(
    `UPDATE hogcaster_broadcasts SET status = 'sending', updated_at = now()
     WHERE id = $1 AND status = 'draft' RETURNING *`,
    [broadcastId]
  );

  if (!updated.rows[0]) {
    const existing = await db.broadcasts.get(broadcastId);
    if (!existing) return err({ code: 'NOT_FOUND', message: 'Broadcast not found' });
    return err({ code: 'INVALID_STATE', message: `Cannot send: broadcast is ${existing.status}` });
  }

  // State is now 'sending' — safe to trigger Inngest
  await inngest.send({
    id: `broadcast-send-${broadcastId}`,  // 24h event dedup
    name: 'broadcast/send',
    data: { broadcastId },
  });
  return ok(updated.rows[0]);
}
```

This prevents the race condition where two concurrent `sendNow()` calls both read `status = 'draft'` and both trigger Inngest events.

### State Guards for Update

Not all fields are mutable in all statuses. The `update()` method enforces these guards:

| Status | Mutable Fields | Immutable Fields |
|--------|---------------|-----------------|
| `draft` | All fields (name, subject, bodyMarkdown, fromEmail, fromName, replyTo) | — |
| `sending` | None | All fields |
| `sent` | `name` only (for admin labeling) | subject, body, from, cohort |
| `failed` | `name` only | All other fields |

```typescript
async function update(
  id: string,
  input: UpdateBroadcastInput
): Promise<Result<Broadcast, BroadcastError>> {
  const broadcast = await db.broadcasts.get(id);
  if (!broadcast) return err({ code: 'NOT_FOUND', message: 'Broadcast not found' });

  if (broadcast.status === 'sending') {
    return err({ code: 'INVALID_STATE', message: 'Cannot edit a broadcast that is currently sending' });
  }

  if ((broadcast.status === 'sent' || broadcast.status === 'failed') && hasNonNameFields(input)) {
    return err({ code: 'INVALID_STATE', message: 'Only the name can be edited after sending' });
  }

  return ok(await db.broadcasts.update(id, input));
}
```

### Stats Aggregation Query

Broadcast stats are stored as denormalized counters on the `broadcasts` table (updated atomically by webhook processing). For cases where a re-count is needed:

```sql
-- Aggregate stats from hogcaster_broadcast_sends
SELECT
  COUNT(*) FILTER (WHERE status = 'sent') AS sent,
  COUNT(*) FILTER (WHERE status = 'delivered') AS delivered,
  COUNT(*) FILTER (WHERE status = 'opened') AS opened,
  COUNT(*) FILTER (WHERE status = 'clicked') AS clicked,
  COUNT(*) FILTER (WHERE status = 'bounced') AS bounced,
  COUNT(*) FILTER (WHERE status = 'complained') AS complained,
  COUNT(*) FILTER (WHERE status = 'failed') AS failed
FROM hogcaster_broadcast_sends
WHERE broadcast_id = $1;
```

### body_html Lifecycle

The `body_html` field on the `broadcasts` table is **not pre-computed and stored**. Instead, HTML is generated on-demand per batch during the send flow:

1. The admin composes in `body_markdown` (stored in the broadcasts table)
2. At send time, the Inngest `send-batch` function converts `body_markdown` → HTML once per batch via `renderer.markdownToHtml()`
3. Template variables are then substituted per recipient (each recipient gets personalized HTML)
4. The rendered HTML is passed directly to Resend — it is not written back to the `broadcasts` table

**Rationale:** Since template variables differ per recipient (e.g., `{{first_name}}`), there is no single "body_html" that applies to all recipients. Generating HTML per batch keeps the pipeline stateless and avoids storing stale or misleading HTML.

The `body_html` column in the schema exists for potential future use (e.g., caching a "preview" version) but is not populated during the v1.0 send flow.

### Cohort Immutability Assumption

During a broadcast send, HogCaster assumes the **cohort membership is fixed at the point of fetching** (Step 2 of the send-broadcast Inngest function). If a person joins or leaves the PostHog cohort after the fetch, they will not be included/excluded from the current broadcast. This is acceptable because:

1. Cohort changes during the ~minutes of a broadcast send are rare
2. Re-fetching per batch would be expensive and create inconsistencies
3. The next broadcast will pick up the current cohort state

### Idempotency

Two mechanisms prevent duplicate sends:
- **`Idempotency-Key`** (HTTP request header): Format `${broadcastId}-batch-${batchIndex}`. Resend deduplicates batch API requests within 24h.
- **`X-Entity-Ref-ID`** (email header): Format `${broadcastId}-${posthogDistinctId}`. Prevents Gmail from threading unrelated broadcast emails.
- Safe to retry failed batches

### Rate Limiting

Resend has a 2 req/sec default limit. Options:
1. Configure Inngest throttle (recommended)
2. Add delays between batch sends
3. Use Resend's batch API (100 emails = 1 request)

Recommended: Inngest throttle (lossless queuing):

```typescript
inngest.createFunction({
  id: 'send-batch',
  throttle: {
    limit: 2,
    period: '1s',
  },
});
```

### Pause/Resume (v1.1)

> **v1.1** — Pause/resume functionality is deferred to v1.1.

When paused:
1. Set status to 'paused'
2. Inngest function checks status before each batch
3. If paused, exit early
4. Resume triggers new Inngest event to continue

### Error Handling

#### Failure Threshold

A broadcast is marked as `failed` when:
- **Fatal errors**: Resend API returns 401 (invalid API key) or is unreachable — stop immediately
- **Batch failure threshold**: If >50% of batches in a broadcast fail with non-retryable errors, mark the broadcast as `failed`

Individual email failures within a successful batch do **not** fail the broadcast.

#### Resend Error Classification

| HTTP Status | Classification | Action |
|-------------|---------------|--------|
| 200 | Success | Continue |
| 400 | **Permanent** — invalid request data | Log error, record individual failures in `broadcast_sends`, continue remaining batches |
| 401 | **Permanent** — invalid API key | Stop broadcast immediately, set status to `failed` |
| 422 | **Permanent** — validation error | Log error, skip invalid emails, continue |
| 429 | **Retryable** — rate limited | Inngest handles retry with backoff |
| 500, 502, 503 | **Retryable** — server error | Inngest handles retry with backoff |

#### Partial Failure Handling

When a batch partially fails:

```typescript
// In send-batch Inngest function
const result = await resend.sendBatch({ emails: batchEmails });

if (!result.ok) {
  if (result.error.code === 'UNAUTHORIZED') {
    // Fatal: stop the entire broadcast
    await db.broadcasts.update(broadcastId, {
      status: 'failed',
      error: 'Resend API key is invalid. Please update your Resend connection.',
    });
    throw new Error('Fatal: Resend API key invalid');
  }

  if (result.error.code === 'RATE_LIMITED') {
    // Retryable: Inngest will retry with backoff
    throw new Error(`Rate limited, retry after ${result.error.retryAfter}s`);
  }

  // Other errors: record failures for individual sends, continue
  for (const email of batchEmails) {
    await db.broadcastSends.update(
      { broadcast_id: broadcastId, email: email.to },
      { status: 'failed', error: result.error.message }
    );
  }
  await db.broadcasts.incrementStats(broadcastId, { failed: batchEmails.length });
  // Continue to next batch
  return;
}

// Success: record sent status for each email
for (let i = 0; i < batchEmails.length; i++) {
  await db.broadcastSends.update(
    { broadcast_id: broadcastId, email: batchEmails[i].to },
    { status: 'sent', resend_email_id: result.value.data[i].id, sent_at: new Date() }
  );
}
await db.broadcasts.incrementStats(broadcastId, { sent: batchEmails.length });
```

#### Broadcast Completion Detection

After all batch events are processed, the orchestrator checks final state:

```typescript
// In send-broadcast Inngest function, after fan-out completes
const broadcast = await db.broadcasts.get(broadcastId);
const failedCount = broadcast.stats_failed;
const totalRecipients = broadcast.total_recipients;

if (failedCount > totalRecipients * 0.5) {
  await db.broadcasts.update(broadcastId, {
    status: 'failed',
    error: `${failedCount}/${totalRecipients} sends failed (>50% failure rate)`,
  });
} else {
  await db.broadcasts.update(broadcastId, {
    status: 'sent',
    sent_at: new Date(),
  });
}
```

#### Webhook-Based Failure Tracking

In addition to immediate batch-level failures, Resend may report failures asynchronously via the `email.failed` webhook. This occurs when:
- An email was initially accepted (status: `sent`) but later failed to process (e.g., "reached_daily_quota")
- The failure reason is provided in `webhook.data.failed.reason`

The webhook processor handles `email.failed` events by:
1. Updating `broadcast_sends.status` to `'failed'` and setting `failed_at` timestamp
2. Recording the failure reason in `broadcast_sends.error`
3. Incrementing `broadcasts.stats_failed` via `recordDeliveryEvent('failed')`

Unlike immediate batch failures, webhook-based failures do **not** transition the broadcast from `sent` to `failed` status — the broadcast is already complete. The stats counters reflect the final disposition.

See [Webhook Processor](./webhook-processor.md#status-mapping) and [Integration Spec](../integration/module-wiring.md) for the webhook processing flow.

## Testing

### Unit Tests

```typescript
describe('create', () => {
  it('creates broadcast in draft status', async () => {
    const result = await manager.create({
      name: 'Test',
      cohortId: 'cohort_abc',
      subject: 'Hello',
      bodyMarkdown: '# Hi',
      fromEmail: 'test@example.com',
    });
    expect(result.ok).toBe(true);
    expect(result.value.status).toBe('draft');
  });

  it('validates cohort exists', async () => {
    posthog.getCohort.mockResolvedValue({ ok: false, error: { code: 'NOT_FOUND' } });
    const result = await manager.create({ ...validInput, cohortId: 'invalid_cohort' });
    expect(result.error.code).toBe('COHORT_NOT_FOUND');
  });
});

describe('sendNow', () => {
  it('transitions draft to sending', async () => {
    const result = await manager.sendNow(draftBroadcast.id);
    expect(result.value.status).toBe('sending');
    expect(inngest.send).toHaveBeenCalledWith({
      name: 'broadcast/send',
      data: { broadcastId: draftBroadcast.id },
    });
  });

  it('rejects if already sending', async () => {
    const result = await manager.sendNow(sendingBroadcast.id);
    expect(result.error.code).toBe('INVALID_STATE');
  });
});
```

## Dependencies

- Database client
- PostHog client
- Resend client
- Subscription manager
- Email renderer
- Inngest client
- Result type utilities from `@/lib/result`

## Notes

- A `DELETE /api/broadcasts/:id` endpoint exists — see [API Endpoints Spec](../api/endpoints.md). Deletes cascade to `hogcaster_broadcast_sends`.

## See Also

- [PostHog Client Spec](./posthog-client.md) - Fetches cohort members
- [Resend Client Spec](./resend-client.md) - Sends emails
- [Subscription Manager Spec](./subscription-manager.md) - Filters recipients
- [Email Renderer Spec](./email-renderer.md) - Renders templates
- [Inngest Functions Spec](./inngest-functions.md) - Background job patterns
- [API Endpoints Spec](../api/endpoints.md) - Broadcast CRUD endpoints
- [Data Schema Spec](../data/schema.md) - Broadcasts table definition

# Inngest Functions Spec

## Overview

Inngest provides serverless-native job orchestration for HogCaster. It handles:
- Background processing for broadcast sends
- Fan-out pattern for parallel batch processing
- Rate limiting to respect Resend API limits
- Automatic retries with exponential backoff
- Progress tracking across distributed jobs

Inngest is the coordination layer between HogCaster's API and the email sending infrastructure. When a user triggers a broadcast send, Inngest manages the entire lifecycle: fetching cohort members, filtering subscriptions, chunking recipients, and coordinating with Resend's batch API.

**Single-tenant:** No org scoping. Throttle keys use broadcastId only.

## Public Interface

### Types

```typescript
// Event triggered to start a broadcast send
export interface SendBroadcastEvent {
  name: 'broadcast/send';
  data: {
    broadcastId: string;
  };
}

// Event triggered for each batch of recipients
export interface SendBatchEvent {
  name: 'broadcast/send-batch';
  data: {
    broadcastId: string;
    batchIndex: number;
    totalBatches: number;
    recipients: BatchRecipient[];
  };
}

// Recipient data for batch processing
export interface BatchRecipient {
  posthogDistinctId: string;
  email: string;
  properties: Record<string, unknown>;
}

// Batch send result
export interface BatchSendResult {
  batchIndex: number;
  sent: number;
  failed: number;
  errors: Array<{
    email: string;
    error: string;
  }>;
}

// Inngest client configuration
export interface InngestConfig {
  id: string;
  eventKey?: string;
  baseUrl?: string; // For local development
}
```

### Function Configurations

```typescript
// send-broadcast function config
export const sendBroadcastConfig = {
  id: 'send-broadcast',
  name: 'Send Broadcast',
  retries: 3,
  concurrency: {
    limit: 1,
    key: 'event.data.broadcastId', // Only one send per broadcast at a time
    scope: 'fn',
  },
};

// send-batch function config
export const sendBatchConfig = {
  id: 'send-batch',
  name: 'Send Email Batch',
  retries: 3,
  throttle: {
    limit: 2,
    period: '1s', // Match Resend's 2 req/sec default limit
    // Note: Inngest throttle is lossless — excess function runs are queued (FIFO), not skipped.
    // This differs from rateLimit which is lossy (function runs are skipped; events are still
    // stored by Inngest). See "Rate Limiting Configuration" below.
  },
  onFailure: handleBatchFailure,
};
```

### Inngest Client Setup

```typescript
import { Inngest } from 'inngest';

type Events = {
  'broadcast/send': SendBroadcastEvent;
  'broadcast/send-batch': SendBatchEvent;
};

export const inngest = new Inngest({
  id: 'hogcaster',
  schemas: new EventSchemas().fromRecord<Events>(),
});
```

## Function Definitions

### send-broadcast Function

The primary orchestration function triggered by `broadcast/send` event.

```typescript
import { inngest } from '@/inngest/client';
import { NonRetriableError } from 'inngest';

export const sendBroadcast = inngest.createFunction(
  {
    id: 'send-broadcast',
    retries: 3,
    idempotency: 'event.data.broadcastId',  // 24h dedup per broadcast
    concurrency: {
      limit: 1,
      key: 'event.data.broadcastId',
      scope: 'fn',
    },
    onFailure: async ({ error, event, step, runId }) => {
      // NOTE: `event` here is the `inngest/function.failed` system event, NOT the original
      // `broadcast/send` event. The original event is nested at `event.data.event`.
      // `runId` is the unique identifier for the failed function execution.
      const { broadcastId } = event.data.event.data;

      await step.run('mark-failed', async () => {
        await db.broadcasts.update(broadcastId, {
          status: 'failed',
          error: error.message,
        });
      });
    },
  },
  { event: 'broadcast/send' },
  async ({ event, step }) => {
    const { broadcastId } = event.data;

    // Step 1: Load broadcast data
    const broadcast = await step.run('load-broadcast', async () => {
      const result = await db.broadcasts.get(broadcastId);
      if (!result) {
        throw new NonRetriableError(`Broadcast ${broadcastId} not found`);
      }
      if (result.status !== 'sending') {
        throw new NonRetriableError(
          `Broadcast in invalid state: ${result.status}`
        );
      }
      return result;
    });

    // Step 2: Fetch all cohort members from PostHog
    const cohortMembers = await step.run('get-cohort-members', async () => {
      const members: CohortMember[] = [];
      for await (const batch of posthog.getAllCohortMembers(broadcast.cohortId)) {
        if (batch.ok) {
          members.push(...batch.value);
        }
      }
      return members;
    });

    // Step 3: Filter to only subscribed recipients
    const recipients = await step.run('filter-subscribed', async () => {
      const { subscribed } = await subscriptions.filterSubscribed({
        cohortMembers: cohortMembers.map((m) => ({
          posthogDistinctId: m.distinctId,
          email: m.properties.email,
          properties: m.properties,
        })),
      });
      return subscribed;
    });

    // Step 4: Pre-create broadcast_sends records with 'pending' status
    // This gives us stable send IDs for unsubscribe URLs before emails are sent
    const sendRecords = await step.run('pre-create-sends', async () => {
      const sends = recipients.map((recipient) => ({
        broadcastId,
        email: recipient.email,
        posthogDistinctId: recipient.posthogDistinctId,
        status: 'pending',
        idempotencyKey: `${broadcastId}-${recipient.email}`,
      }));

      // Upsert using idempotency key — returns created records with IDs
      return db.broadcastSends.upsertMany(sends);
    });

    if (recipients.length === 0) {
      await step.run('mark-sent-empty', async () => {
        await db.broadcasts.update(broadcastId, {
          status: 'sent',
          sentAt: new Date(),
          total_recipients: 0,
        });
      });
      return { sent: 0, batches: 0 };
    }

    // Step 5: Update total recipient count
    await step.run('update-total', async () => {
      await db.broadcasts.update(broadcastId, {
        total_recipients: recipients.length,
      });
    });

    // Step 6: Fan-out to batch sends
    const BATCH_SIZE = 100; // Resend batch API limit
    const batches = chunkArray(recipients, BATCH_SIZE);
    const sendBatches = chunkArray(sendRecords, BATCH_SIZE);

    // Store total batches for completion tracking
    await step.run('init-batch-tracking', async () => {
      await db.broadcasts.update(broadcastId, {
        total_batches: batches.length,
        batches_completed: 0,
      });
    });

    // LIMIT: step.sendEvent() supports max 5,000 events per call (512KB payload limit).
    // With BATCH_SIZE=100, this supports up to 500,000 recipients per sendEvent call.
    // For larger cohorts, chunk the sendEvent calls into groups of ≤5,000 events.
    // See "Fan-out Limits" section below.
    const MAX_EVENTS_PER_SEND = 5_000;
    const batchEvents = batches.map((batch, index) => ({
      id: `broadcast-send-batch-${broadcastId}-${index}`,  // 24h event dedup
      name: 'broadcast/send-batch' as const,
      data: {
        broadcastId,
        batchIndex: index,
        totalBatches: batches.length,
        recipients: batch,
        sendIds: sendBatches[index].map((s: { id: string }) => s.id),
      },
    }));

    // Chunk events to stay within step.sendEvent() 5,000 event limit
    const eventChunks = chunkArray(batchEvents, MAX_EVENTS_PER_SEND);
    for (let i = 0; i < eventChunks.length; i++) {
      await step.sendEvent(`fan-out-batches-${i}`, eventChunks[i]);
    }

    // NOTE: Do NOT mark broadcast as 'sent' here. The orchestrator cannot know
    // when all batches complete because sendEvent is fire-and-forget (it does
    // not provide built-in parent-child completion tracking; use step.invoke()
    // if synchronous tracking is required).
    // Instead, each send-batch function increments batches_completed.
    // The final batch to complete detects batches_completed === total_batches
    // and marks the broadcast as 'sent'. See send-batch Step 8 below.

    return {
      totalRecipients: recipients.length,
      batches: batches.length,
    };
  }
);
```

### send-batch Function

Processes a single batch of recipients with isolation and independent retries.

```typescript
import { inngest } from '@/inngest/client';
import { NonRetriableError, RetryAfterError } from 'inngest';

export const sendBatch = inngest.createFunction(
  {
    id: 'send-batch',
    retries: 3,
    throttle: {
      limit: 2,
      period: '1s', // Match Resend's 2 req/sec default limit
    },
    onFailure: async ({ error, event, step, runId }) => {
      // NOTE: `event` here is the `inngest/function.failed` system event, NOT the original
      // `broadcast/send-batch` event. The original event is nested at `event.data.event`.
      // `runId` is the unique identifier for the failed function execution.
      const { broadcastId, batchIndex, recipients } = event.data.event.data;

      await step.run('record-batch-failure', async () => {
        // Check how many sends were already recorded for this batch
        // to avoid double-counting if some succeeded before the failure
        const alreadyRecorded = await db.broadcastSends.countByBatchIndex(
          broadcastId,
          batchIndex
        );
        const unrecordedCount = recipients.length - alreadyRecorded;

        if (unrecordedCount > 0) {
          await db.broadcasts.incrementStats(broadcastId, {
            failed: unrecordedCount,
          });
        }
      });

      // Still need to mark batch as completed for broadcast completion tracking
      await step.run('check-broadcast-completion-on-failure', async () => {
        const updated = await db.broadcasts.incrementBatchesCompleted(broadcastId);
        if (updated.batches_completed >= updated.total_batches) {
          await db.broadcasts.update(broadcastId, {
            status: 'sent', // All batches attempted, even if some failed
            sentAt: new Date(),
          });
        }
      });
    },
  },
  { event: 'broadcast/send-batch' },
  async ({ event, step }) => {
    const { broadcastId, batchIndex, totalBatches, recipients, sendIds } = event.data;

    // Step 1: Load broadcast for template data
    const broadcast = await step.run('load-broadcast', async () => {
      const result = await db.broadcasts.get(broadcastId);
      if (!result) {
        throw new NonRetriableError(`Broadcast ${broadcastId} not found`);
      }
      return result;
    });

    // Step 2: Load Resend connection
    const resendConnection = await step.run('load-resend-connection', async () => {
      const conn = await db.resendConnections.get();
      if (!conn) {
        throw new NonRetriableError('No Resend connection configured');
      }
      return conn;
    });

    // Step 3: Convert markdown to HTML, then render templates for all recipients
    const emails = await step.run('render-templates', async () => {
      // Convert markdown body to HTML (once per batch, not per recipient)
      const baseHtml = renderer.markdownToHtml(broadcast.bodyMarkdown);

      return recipients.map((recipient, index) => {
        const sendId = sendIds[index]; // Pre-created broadcast_sends.id

        const rendered = renderer.renderTemplate(baseHtml, {
          email: recipient.email,
          distinct_id: recipient.posthogDistinctId,
          ...recipient.properties,
        });

        const renderedSubject = renderer.renderTemplate(broadcast.subject, {
          email: recipient.email,
          distinct_id: recipient.posthogDistinctId,
          ...recipient.properties,
        });

        return {
          from: `${broadcast.fromName || ''} <${broadcast.fromEmail}>`.trim(),
          to: recipient.email,
          subject: renderedSubject.text,
          html: rendered.html,
          text: rendered.text,
          tags: [
            { name: 'broadcast_id', value: broadcastId },
            { name: 'distinct_id', value: recipient.posthogDistinctId },
          ],
          headers: {
            // X-Entity-Ref-ID prevents Gmail from threading unrelated broadcast emails
            'X-Entity-Ref-ID': `${broadcastId}-${recipient.posthogDistinctId}`,
            'List-Unsubscribe': `<https://${process.env.APP_URL}/unsubscribe/${sendId}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        };
      });
    });

    // Unsubscribe Link Injection:
    // - The unsubscribe link is injected into the email HTML footer by the email-renderer
    //   (via wrapEmailHtml's unsubscribeUrl option) during the render-templates step above
    // - Format: https://${APP_URL}/unsubscribe/${sendId}
    //   where sendId is the pre-created broadcast_sends.id
    // - List-Unsubscribe and List-Unsubscribe-Post headers are set per RFC 8058
    //   to enable one-click unsubscribe in supporting email clients (Gmail, Apple Mail)
    // - The sendId is available because broadcast_sends records are pre-created
    //   in the send-broadcast orchestrator (Step 4) before fan-out

    // Step 4: Send via Resend batch API
    // Two layers of dedup:
    //   - Idempotency-Key (HTTP request header): API-level dedup per batch request
    //   - X-Entity-Ref-ID (email header): Gmail threading prevention per email
    const sendResult = await step.run('send-emails', async () => {
      const resend = createResendClient(resendConnection.apiKey);

      try {
        const result = await resend.batch.send(emails, {
          idempotencyKey: `${broadcastId}-batch-${batchIndex}`,
        });
        // Resend batch API returns an array of { id } for each email.
        // Parse success/failure: entries with an id are successful,
        // entries without (or with error) are failures.
        const successes: Array<{ id: string }> = [];
        const failures: Array<{ email: string; error: string }> = [];

        (result.data ?? []).forEach((entry: any, index: number) => {
          if (entry.id) {
            successes.push({ id: entry.id });
          } else {
            failures.push({
              email: recipients[index].email,
              error: entry.error?.message ?? 'Unknown send error',
            });
          }
        });

        return { ok: true, successes, failures };
      } catch (error: any) {
        // Handle structured errors from Resend client (check error.code first)
        if (error.code) {
          // Idempotency errors (see resend-client.md for details)
          if (error.code === 'IDEMPOTENCY_KEY_INVALID') {
            // Fail-fast: Invalid key format indicates a bug in key generation
            throw new NonRetriableError(
              `Invalid idempotency key format: ${error.message}`
            );
          }

          if (error.code === 'IDEMPOTENT_REQUEST_MISMATCH') {
            // Fail-fast: Same key used for different payloads indicates a serious bug
            throw new NonRetriableError(
              `Idempotency key collision detected: ${error.message}`
            );
          }

          if (error.code === 'CONCURRENT_IDEMPOTENT_REQUEST') {
            // Retry: Temporary conflict, Resend is still processing the first request
            // Inngest will retry with exponential backoff
            throw new Error(
              `Concurrent idempotent request, will retry: ${error.message}`
            );
          }

          // Rate limiting
          if (error.code === 'RATE_LIMITED') {
            const retryAfter = error.retryAfter || 60;
            throw new RetryAfterError(
              'Rate limited by Resend',
              new Date(Date.now() + retryAfter * 1000)
            );
          }

          // Daily limit reached
          if (error.code === 'DAILY_LIMIT') {
            throw new NonRetriableError(
              `Daily send limit reached: ${error.message}`
            );
          }

          // Validation errors (invalid email data)
          if (error.code === 'VALIDATION_ERROR') {
            throw new NonRetriableError(
              `Validation error in batch: ${error.message}`
            );
          }

          // Unauthorized (invalid API key)
          if (error.code === 'UNAUTHORIZED') {
            throw new NonRetriableError(
              `Resend API authentication failed: ${error.message}`
            );
          }
        }

        // Fallback: Handle raw HTTP errors (if Resend client doesn't wrap them)
        if (error.statusCode === 429) {
          const retryAfter = error.headers?.['retry-after'] || 60;
          throw new RetryAfterError(
            'Rate limited by Resend',
            new Date(Date.now() + parseInt(retryAfter) * 1000)
          );
        }

        if (error.statusCode === 400 || error.statusCode === 401) {
          throw new NonRetriableError(`Resend API error: ${error.message}`);
        }

        // Unknown/transient error - let Inngest retry
        throw error;
      }
    });

    // Step 5: Update pre-created broadcast_sends records (pending → sent/failed)
    // Records were pre-created in the orchestrator to provide stable send IDs for
    // unsubscribe URLs. Now we UPSERT to update status, resend email ID, and timestamps.
    await step.run('record-sends', async () => {
      const sends = recipients.map((recipient, index) => ({
        broadcastId,
        email: recipient.email,
        posthogDistinctId: recipient.posthogDistinctId,
        status: sendResult.successes[index]?.id ? 'sent' : 'failed',
        resendEmailId: sendResult.successes[index]?.id ?? null,
        sentAt: new Date(),
        idempotencyKey: `${broadcastId}-${recipient.email}`,
      }));

      // Upsert: ON CONFLICT (idempotency_key) DO UPDATE
      // Updates existing 'pending' records to 'sent' or 'failed'
      await db.broadcastSends.upsertMany(sends);
    });

    // Step 6: Update broadcast stats using actual success/failure counts
    // (Note: step numbering continues from send-broadcast's Step 6 fan-out)
    await step.run('update-stats', async () => {
      await db.broadcasts.incrementStats(broadcastId, {
        sent: sendResult.successes.length,
        failed: sendResult.failures.length,
      });
    });

    // Step 7: Capture PostHog events (only for successful sends)
    await step.run('capture-posthog-events', async () => {
      const events = sendResult.successes.map((success, index) => ({
        distinctId: recipients[index].posthogDistinctId,
        event: 'email_sent',
        properties: {
          broadcast_id: broadcastId,
          broadcast_name: broadcast.name,
          email_id: success.id,
          email: recipients[index].email,
          batch_index: batchIndex,
          $set: {
            last_email_sent_at: new Date().toISOString(),
          },
        },
      }));

      await posthog.captureBatch(events);
    });

    // Step 8: Increment batches_completed and check if broadcast is done
    await step.run('check-broadcast-completion', async () => {
      const updated = await db.broadcasts.incrementBatchesCompleted(broadcastId);
      // Atomic increment returns the new value; if all batches done, mark sent
      if (updated.batches_completed >= updated.total_batches) {
        await db.broadcasts.update(broadcastId, {
          status: 'sent',
          sentAt: new Date(),
        });
      }
    });

    return {
      batchIndex,
      sent: sendResult.successes.length,
      failed: sendResult.failures.length,
      errors: sendResult.failures,
    };
  }
);
```

## Step Methods Reference

HogCaster's Inngest functions use several key step methods for orchestration. This section documents the methods used in v1.0 and those planned for future versions.

### step.run()

Executes retriable code with automatic memoization. Each step is identified by a unique ID and will not be re-executed if the function retries.

```typescript
const result = await step.run('step-id', async () => {
  // Your code here - automatically retried on failure
  return { data: 'result' };
});
```

**Used in HogCaster:**
- All database operations (load-broadcast, pre-create-sends, etc.)
- External API calls (get-cohort-members, send-emails)
- Data transformations (filter-subscribed, render-templates)

**Key properties:**
- Independent retry counter per step (default 4 retries = 5 total attempts)
- Return value is memoized and reused on function retry
- Maximum 1,000 steps per function

### step.sendEvent()

Triggers other Inngest functions by sending events. Used for fan-out patterns where a parent function spawns multiple child functions.

```typescript
// Single event
await step.sendEvent('trigger-child', {
  name: 'broadcast/send-batch',
  data: { broadcastId, batchIndex: 0, recipients },
});

// Multiple events (fan-out)
await step.sendEvent('fan-out-batches', [
  { name: 'broadcast/send-batch', data: { batchIndex: 0, ... } },
  { name: 'broadcast/send-batch', data: { batchIndex: 1, ... } },
  // ... up to 5,000 events per request
]);
```

**Used in HogCaster:**
- `send-broadcast` function fans out to multiple `send-batch` functions
- Each batch is processed independently with its own retries

**Limits:**
- Maximum 5,000 events per `step.sendEvent()` call
- Default payload limit of 512KB (adjustable)
- Events are queued and may execute in any order (FIFO within same function)

### step.waitForEvent()

Pauses function execution until a specific event is received or a timeout occurs.

```typescript
// Wait up to 7 days for a completion event
const event = await step.waitForEvent('wait-for-completion', {
  event: 'external/task.completed',
  timeout: '7d',
  match: 'data.taskId', // Match field between trigger and wait event
});
```

**Race Condition Warning:** `step.waitForEvent()` only catches events sent *after* the function reaches the wait step. If a child function or external system sends the completion event before the parent executes `waitForEvent()`, the event will be missed. Design patterns accordingly (e.g., use database-backed status checks or `step.invoke()` for synchronous tracking).

**Key properties:**
- `match` and `if` parameters are **mutually exclusive**
- Consumes one step in the function's 1,000-step limit

### step.invoke()

Calls another Inngest function directly and waits for its result.

```typescript
const result = await step.invoke('process-item', {
  function: processItemFunction,
  data: { itemId: '123' },
});
```

**Parent-Child Tracking:** Unlike `step.sendEvent()`, `step.invoke()` provides **built-in parent-child completion tracking**. The parent function pauses until the child completes and receives the child's return value.

**Key properties:**
- Default timeout is 1 year
- If the invoked function fails, the calling step throws a `NonRetriableError`

### step.sleepUntil()

Pauses function execution until a specific datetime. The function resumes automatically at the specified time without consuming compute resources while sleeping.

```typescript
// ISO datetime string
await step.sleepUntil('wait-until-send', '2026-03-15T09:00:00Z');

// Date object
const sendTime = new Date('2026-03-15T09:00:00');
await step.sleepUntil('wait-until-send', sendTime);

// Temporal types (v3.33.0+)
await step.sleepUntil(
  'wait-until-send',
  Temporal.Instant.from('2026-03-15T09:00:00Z')
);

await step.sleepUntil(
  'wait-until-send',
  Temporal.ZonedDateTime.from('2026-03-15T09:00:00-08:00[America/Los_Angeles]')
);
```

**Planned for HogCaster v1.1:**
- Scheduled broadcast sends (using `broadcasts.scheduled_for` timestamp)
- The `send-broadcast` function will use `step.sleepUntil()` to wait until the scheduled send time

**Type support:**
- `string` - ISO 8601 datetime string
- `Date` - JavaScript Date object
- `Temporal.Instant` - UTC instant (v3.33.0+)
- `Temporal.ZonedDateTime` - Timezone-aware datetime (v3.33.0+)

**Limits:**
- Maximum sleep duration: 1 year (7 days on Inngest free tier)
- Sleeping functions do not count against concurrency limits

**Note:** For relative delays (e.g., "wait 30 minutes"), use `step.sleep()` instead, which accepts duration strings like `"30m"`, `"2h"`, or `"1d"`.

---

*For complete documentation of all Inngest step methods, see `research/inngest.md` Section 7.*

## Step-Level Timeouts

Critical steps that call external APIs should have explicit timeout configurations to prevent indefinite hangs:

| Step | Timeout | Rationale |
|------|---------|-----------|
| `get-cohort-members` (PostHog fetch) | 30s | Large cohorts may require many paginated requests; PostHog rate limits can cause delays |
| `send-emails` (Resend batch send) | 15s | Resend batch API should respond quickly; timeout indicates an API issue |
| `load-broadcast` (DB query) | 5s | Simple DB lookup; should be fast |
| `render-templates` (CPU-bound) | 10s | Template rendering for 100 recipients should be fast |
| `capture-posthog-events` (PostHog capture) | 10s | Batch capture; failure is non-critical |

Inngest does not have a per-step timeout configuration. Instead, implement timeouts using `AbortController` within step handlers:

```typescript
await step.run('send-emails', async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);

  try {
    const result = await resend.batch.send(emails, { signal: controller.signal });
    return result;
  } finally {
    clearTimeout(timeout);
  }
});
```

**Function-level timeout:** The overall function timeout is configured in Inngest Cloud (default 300s). This is sufficient for the send-broadcast orchestrator. Individual send-batch functions should complete well within this limit.

**Step-level hard limit:** Each individual `step.run()` has an Inngest-enforced hard timeout of **2 hours**. This cannot be extended. The `AbortController` timeouts in the table above are application-level safeties that trigger well before the hard limit. If a step exceeds 2 hours, Inngest terminates it and triggers a retry (if retries remain).

## Inngest System Limits

Reference table of Inngest platform limits relevant to HogCaster:

| Limit | Value | HogCaster Impact |
|-------|-------|------------------|
| Step return data | 4MB max | The `get-cohort-members` step returns all members as an array. For very large cohorts (100K+), this payload could approach the limit. Monitor step output size. |
| Function run state | 32MB max | Cumulative size of all step return values in a single function run. The `send-broadcast` orchestrator accumulates cohort member data plus batch metadata. |
| Per-step execution timeout | 2 hours | Hard ceiling enforced by Inngest. Use shorter `AbortController` timeouts for external API calls (see Step-Level Timeouts above). |
| Events per `step.sendEvent()` | 5,000 | Already handled: `broadcast-manager.md` chunks events into groups of 5,000. |
| Send event payload | 512KB default | Per `step.sendEvent()` call. Adjustable in Inngest Cloud settings. |
| Steps per function | 1,000 | The `send-broadcast` orchestrator uses ~6 steps. `send-batch` uses ~8 steps. Well within limits. |
| `step.invoke()` timeout | 1 year | Default timeout when calling another function. |
| Max retries | 20 | Inngest platform maximum. HogCaster uses 3 retries (4 total attempts including initial). Inngest default is 4 retries (5 attempts). |
| Concurrency exclusion | Sleeping functions | Functions waiting in `step.sleep()` or `step.sleepUntil()` do not count against concurrency limits. |

**Large cohort considerations:** For cohorts exceeding ~8,000 members (assuming 500 bytes per member), the `get-cohort-members` step return value approaches the 4MB limit. If the limit is hit, the step will fail. Mitigation strategies for v2+:
- Stream cohort members to the database instead of returning them from the step
- Paginate fan-out: fetch and fan-out in chunks rather than loading all members first

## Dead-Letter Strategy

### onFailure as Dead-Letter Handler

When a `send-batch` function exhausts all retries, the `onFailure` handler acts as a dead-letter processor:

```typescript
onFailure: async ({ error, event, step, runId }) => {
  // NOTE: `event` here is the `inngest/function.failed` system event, NOT the original
  // `broadcast/send-batch` event. The original event is nested at `event.data.event`.
  // `runId` is the unique identifier for the failed function execution.
  const { broadcastId, batchIndex, recipients } = event.data.event.data;

  // 1. Record failed sends with error context for investigation
  await step.run('record-failed-sends', async () => {
    for (const recipient of recipients) {
      await db.broadcastSends.upsert({
        broadcastId,
        email: recipient.email,
        posthogDistinctId: recipient.posthogDistinctId,
        status: 'failed',
        error: error.message,
        failedAt: new Date(),
        batchIndex,
        idempotencyKey: `${broadcastId}-${recipient.email}`,
      });
    }
  });

  // 2. Update broadcast stats
  await step.run('update-failure-stats', async () => {
    const alreadyRecorded = await db.broadcastSends.countByBatchIndex(broadcastId, batchIndex);
    const unrecordedCount = recipients.length - alreadyRecorded;
    if (unrecordedCount > 0) {
      await db.broadcasts.incrementStats(broadcastId, { failed: unrecordedCount });
    }
  });

  // 3. Check for broadcast completion
  await step.run('check-completion', async () => {
    const updated = await db.broadcasts.incrementBatchesCompleted(broadcastId);
    if (updated.batches_completed >= updated.total_batches) {
      await db.broadcasts.update(broadcastId, {
        status: 'sent', // All batches attempted
        sentAt: new Date(),
      });
    }
  });
},
```

### Failed Send Investigation

Failed sends are queryable from `broadcast_sends`:

```sql
-- Find all failed sends for a broadcast
SELECT email, error, failed_at, batch_index
FROM hogcaster_broadcast_sends
WHERE broadcast_id = $1 AND status = 'failed'
ORDER BY batch_index, email;
```

The admin can view these in the broadcast detail page (stats dashboard shows failure count, and a future "View failures" link could show the details).

### Understanding onFailure Event Structure

The `onFailure` handler receives a **system event**, not the original event that triggered the function:

```typescript
interface OnFailureContext {
  error: Error;              // The error that caused the failure
  event: {                   // This is the `inngest/function.failed` system event
    name: 'inngest/function.failed';
    data: {
      event: {               // The original triggering event is nested here
        name: string;        // e.g., 'broadcast/send-batch'
        data: {              // Original event data
          broadcastId: string;
          batchIndex: number;
          // ... other fields
        };
      };
      error: {
        message: string;
        stack?: string;
      };
      function_id: string;   // e.g., 'send-batch'
      run_id: string;        // Same as `runId` parameter
    };
  };
  step: StepTools;
  runId: string;             // Unique identifier for the failed function execution
}
```

**Key points:**
- The `event` parameter is **NOT** your original event — it's `inngest/function.failed`
- To access original event data: `event.data.event.data.yourField`
- The `runId` parameter provides the same value as `event.data.run_id`
- The original event name is at `event.data.event.name`

### Cross-Function Failure Handling with `inngest/function.failed`

The `onFailure` config option runs as part of the failed function. For cross-function failure handling (e.g., alerting systems, centralized logging), create a separate function that listens to the `inngest/function.failed` system event:

```typescript
export const centralizedFailureHandler = inngest.createFunction(
  { id: 'centralized-failure-handler' },
  { event: 'inngest/function.failed' },
  async ({ event, step }) => {
    const {
      function_id,
      run_id,
      error,
      event: originalEvent,
    } = event.data;

    await step.run('alert-team', async () => {
      await slack.send({
        channel: '#alerts',
        text: `Function \`${function_id}\` failed`,
        blocks: [
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*Function:* ${function_id}\n*Run ID:* ${run_id}\n*Error:* ${error.message}`,
            },
          },
          {
            type: 'section',
            fields: [
              {
                type: 'mrkdwn',
                text: `*Original Event:* ${originalEvent.name}`,
              },
              {
                type: 'mrkdwn',
                text: `*Event Data:* \`\`\`${JSON.stringify(originalEvent.data, null, 2)}\`\`\``,
              },
            ],
          },
        ],
      });
    });

    await step.run('log-to-monitoring', async () => {
      await monitoring.logError({
        service: 'hogcaster-inngest',
        function: function_id,
        runId: run_id,
        error: error.message,
        stack: error.stack,
        eventName: originalEvent.name,
        eventData: originalEvent.data,
      });
    });
  }
);
```

**When to use each approach:**

| Approach | Use Case |
|----------|----------|
| `onFailure` config | Function-specific cleanup, update function's own state, maintain broadcast completion tracking |
| `inngest/function.failed` listener | Centralized alerting, monitoring, logging across all functions; external integrations |

**HogCaster uses `onFailure`** for both `send-broadcast` and `send-batch` functions because failure handling is specific to the broadcast workflow (updating status, recording failures, maintaining completion counters). A future v2+ feature could add a centralized failure handler for alerting admins via Slack or email when broadcasts fail.

## Circuit Breaker for Resend Failures

When consecutive Resend API failures occur within a broadcast, it indicates a systemic issue (API outage, invalid API key, rate limit exhaustion). The send-batch function implements a lightweight circuit breaker:

```typescript
// In send-batch, before calling Resend
const recentFailures = await step.run('check-failure-rate', async () => {
  // Count consecutive failed batches for this broadcast
  const result = await db.query(`
    SELECT COUNT(*) as failed_count
    FROM hogcaster_broadcast_sends
    WHERE broadcast_id = $1
      AND status = 'failed'
      AND failed_at > now() - interval '5 minutes'
  `, [broadcastId]);
  return parseInt(result.rows[0].failed_count);
});

const CIRCUIT_BREAKER_THRESHOLD = 3; // 3 consecutive batch failures
if (recentFailures >= CIRCUIT_BREAKER_THRESHOLD) {
  // Stop sending — mark broadcast as failed
  await step.run('circuit-break', async () => {
    await db.broadcasts.update(broadcastId, {
      status: 'failed',
      error: `Paused after ${recentFailures} consecutive batch failures. Check Resend connection.`,
    });
  });
  throw new NonRetriableError(
    `Circuit breaker: ${recentFailures} consecutive failures for broadcast ${broadcastId}`
  );
}
```

This prevents wasting Inngest compute and Resend API calls on a broadcast that is clearly failing.

## Fan-out Pattern

### Why Fan-out?

1. **Isolation**: Each batch has independent retry logic
2. **Parallelism**: Batches can process concurrently (within throttle limits)
3. **Observability**: Each batch is a separate function run in Inngest dashboard
4. **Resilience**: One batch failure doesn't affect others

### Execution Ordering

Inngest guarantees **FIFO ordering within the same function's queue** (except during retries, which may reorder). When `send-broadcast` fans out N batch events, they enter the `send-batch` function's queue in order. However:

- **Correctness does not depend on ordering.** Each batch operates on its own independent slice of recipients. Batch 5 completing before batch 0 produces the same outcome.
- **Retries may violate FIFO.** A retried batch event may execute out of its original order.
- **Throttling preserves FIFO.** The `send-batch` throttle config queues excess runs in FIFO order.

### Batch Size

**Recommended: 100** — Matches Resend's batch API limit of 100 emails per request.

### Fan-out Limits

`step.sendEvent()` has a hard cap of **5,000 events per request** (plus a 512KB default payload limit). With BATCH_SIZE=100, a single `step.sendEvent()` call supports up to 500,000 recipients.

For broadcasts exceeding 5,000 batches, chunk the `step.sendEvent()` calls:

```typescript
const MAX_EVENTS_PER_SEND = 5_000;
const batchEvents = batches.map((batch, index) => ({
  id: `broadcast-send-batch-${broadcastId}-${index}`,  // 24h event dedup
  name: 'broadcast/send-batch' as const,
  data: { broadcastId, batchIndex: index, totalBatches: batches.length, recipients: batch, sendIds: sendBatches[index].map((s: { id: string }) => s.id) },
}));

const eventChunks = chunkArray(batchEvents, MAX_EVENTS_PER_SEND);
for (let i = 0; i < eventChunks.length; i++) {
  await step.sendEvent(`fan-out-batches-${i}`, eventChunks[i]);
}
```

## Parallel Step Execution

### Overview

Inngest supports executing multiple `step.run()` calls in parallel using `Promise.all()`. This is distinct from the fan-out pattern (which uses `step.sendEvent()` to trigger multiple function runs).

**HogCaster v1.0 does not use parallel step execution** — all steps are sequential. This documentation is provided for future reference.

### TypeScript Performance Requirement: `optimizeParallelism`

When using `Promise.all()` with multiple `step.run()` calls in TypeScript, you **must** include `optimizeParallelism: true` in the function configuration. Without it, each parallel step requires **two HTTP requests** instead of one, significantly degrading performance.

```typescript
export const exampleParallelFunction = inngest.createFunction(
  {
    id: 'example-parallel',
    optimizeParallelism: true,  // REQUIRED for efficient parallel steps in TypeScript
  },
  { event: 'example/trigger' },
  async ({ event, step }) => {
    // Create steps without awaiting
    const task1 = step.run('task-1', async () => {
      return await fetchDataFromAPI1();
    });

    const task2 = step.run('task-2', async () => {
      return await fetchDataFromAPI2();
    });

    const task3 = step.run('task-3', async () => {
      return await fetchDataFromAPI3();
    });

    // Await all steps together for parallel execution
    const [result1, result2, result3] = await Promise.all([task1, task2, task3]);

    return { result1, result2, result3 };
  }
);
```

### When to Use Parallel Steps vs Fan-out

| Pattern | Use Case | Performance Config |
|---------|----------|-------------------|
| **Parallel steps** (`Promise.all`) | Small number of related tasks within one function (e.g., 3-5 parallel API calls) | `optimizeParallelism: true` (TypeScript only) |
| **Fan-out** (`step.sendEvent`) | Large number of independent tasks requiring isolation and separate retry logic (e.g., processing 1,000+ items) | Throttle/concurrency limits on child function |

**HogCaster uses fan-out** because it processes hundreds or thousands of email batches, each requiring independent retry logic and rate limiting.

## Rate Limiting Configuration

### Why Throttle Instead of RateLimit?

- **rateLimit**: Skips excess function runs (lossy) — events are still stored by Inngest
- **throttle**: Queues excess function runs in FIFO order (lossless)

For email sending, we use **throttle** because all emails must be sent (no data loss).

### Matching Resend Limits

```typescript
{
  id: 'send-batch',
  throttle: {
    limit: 2,
    period: '1s',
  },
}
```

## Cancellation with `cancelOn`

### Overview

The `cancelOn` config option cancels a running or sleeping function when a specific event is received. This is useful for stopping long-running or queued functions based on external system changes — for example, cancelling pending `send-batch` functions when an admin cancels a broadcast mid-send.

**Key behavior:** Functions are cancelled **between steps**. If a `step.run()` is currently executing, it completes before cancellation takes effect. Steps are treated as atomic operations.

### Config API

```typescript
cancelOn: [
  {
    event: string;    // Required: event name that triggers cancellation
    match?: string;   // Optional: property to match between trigger and cancel events (dot notation)
    if?: string;      // Optional: CEL expression for conditional matching (mutually exclusive with match)
    timeout?: string; // Optional: time window for cancellation (e.g., "1h", "30m")
  },
]
```

**`match` vs `if`:** These are mutually exclusive — you cannot use both on the same cancellation rule. Use `match` for simple equality on a single field; use `if` for complex expressions involving multiple fields or operators.

### HogCaster Application (v1.1)

In v1.0, there is no broadcast cancellation flow — once a broadcast starts sending, it runs to completion. In v1.1, `cancelOn` enables graceful cancellation of pending batch sends:

```typescript
export const sendBatch = inngest.createFunction(
  {
    id: 'send-batch',
    retries: 3,
    throttle: {
      limit: 2,
      period: '1s',
    },
    cancelOn: [
      {
        event: 'broadcast/cancelled',
        if: 'event.data.broadcastId == async.data.broadcastId',
      },
    ],
  },
  { event: 'broadcast/send-batch' },
  async ({ event, step }) => {
    // ... batch send logic
  }
);
```

When the admin cancels a broadcast, the API handler emits a `broadcast/cancelled` event. Inngest cancels all `send-batch` function runs whose `broadcastId` matches, provided they are between steps (sleeping/queued or waiting between step executions).

**Interaction with completion tracking:** Cancelled functions do not execute their remaining steps, including `check-broadcast-completion`. The cancellation flow must handle marking the broadcast as `cancelled` separately — either in the API handler that emits the cancellation event, or via a dedicated Inngest function that listens for `broadcast/cancelled`.

**Why not cancel `send-broadcast`:** The orchestrator function completes quickly (fan-out and return). By the time an admin decides to cancel, `send-broadcast` has already finished. Cancellation targets the `send-batch` functions that may still be queued or throttled.

## Debounce with `debounce`

### Overview

The `debounce` config option delays function execution until a specified period passes without new matching events. When multiple events arrive in quick succession, only the **last** event triggers the function — all earlier events in the series are discarded. This is useful for coalescing bursts of events into a single function execution.

**Typical use cases:**
- Webhook storms from external services (e.g., many rapid updates to the same resource)
- User activity streams where only the final state matters
- Reducing redundant processing when events arrive in bursts

### Config API

```typescript
inngest.createFunction(
  {
    id: 'sync-account-data',
    debounce: {
      period: '5m',                     // Required: wait 5 minutes of quiet before executing
      key: 'event.data.account_id',     // Optional: debounce per account
      timeout: '1h',                    // Optional: max total delay before forcing execution
    },
  },
  { event: 'intercom/company.updated' },
  async ({ event, step }) => {
    // `event` is the LAST event received in the debounce window.
    // All earlier events with the same key were discarded.
    await step.run('sync', async () => {
      return await syncAccountData(event.data.account_id);
    });
  }
);
```

### Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `period` | `string` | Yes | Time to wait for new events before executing. Range: `1s` to `7d` (`168h`). The period resets each time a new matching event arrives. |
| `key` | `string` | No | CEL expression to debounce per unique key value. Without a key, all events for the function share one debounce timer. Examples: `'event.data.account_id'`, `'event.data.account_id + "-" + event.user.email'`. |
| `timeout` | `string` | No | Maximum total time a debounce can be extended before forcing execution. Prevents indefinite delay when events arrive continuously. |

### Key Behaviors

1. **Last event wins.** The function always executes with the most recently received event's data. Earlier events in the debounce window are not accessible.
2. **Period resets on each event.** Every new matching event restarts the debounce timer. The function only executes after `period` elapses with no new events.
3. **`timeout` caps the total delay.** Without `timeout`, a continuous stream of events can delay execution indefinitely. Setting `timeout` guarantees the function runs within that window regardless of incoming events.
4. **Cannot combine with `batchEvents`.** Debounce and batch event processing are mutually exclusive. Use one or the other.
5. **Period range:** Minimum `1s`, maximum `7d` (`168h`).

### HogCaster Applicability

**HogCaster v1.0 does not use `debounce`.** Broadcast sends are explicit, user-triggered actions — the admin clicks "Send" once, producing a single `broadcast/send` event. There is no event stream to debounce.

Potential future use cases where debounce could apply:
- **Webhook coalescing (v2+):** If HogCaster adds support for reacting to PostHog webhook events (e.g., auto-sending when a cohort changes), debounce would prevent triggering multiple sends when PostHog fires rapid successive updates to the same cohort.
- **Draft auto-save:** If the email composer emits save events on each keystroke, debounce would coalesce them into a single save operation after the user stops typing.

## Priority with `priority`

### Overview

The `priority` config option adjusts the execution ordering of function runs based on event data. It uses a CEL expression that evaluates to a time-based priority factor (in seconds), determining when a function run executes relative to other queued runs of the same function.

Priority is most useful when combined with a flow control option that limits throughput (such as `concurrency` or `throttle`), because jobs accumulate in the queue when throughput is constrained — giving priority a backlog to reorder.

### Config API

```typescript
inngest.createFunction(
  {
    id: 'ai-generate-summary',
    priority: {
      // Enterprise accounts run ahead of jobs enqueued up to 120 seconds ago.
      // All other accounts run with no priority adjustment.
      run: "event.data.account_type == 'enterprise' ? 120 : 0",
    },
  },
  { event: 'ai/summary.requested' },
  async ({ event, step }) => {
    // This function run is prioritized based on account type
  }
);
```

### Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `run` | `string` | Yes | A CEL expression that must return an integer between -600 and 600 (by default). The original event is accessible via dot-notation (e.g., `event.data.plan`). |

**Expression examples:**
- `"event.data.priority"` — Return the priority directly from event data (must be an integer within range)
- `"event.data.plan == 'enterprise' ? 180 : 0"` — Conditional priority based on a string field

### Key Behaviors

1. **Positive values run sooner.** A return value of 120 means the function run executes before any runs enqueued within the last 120 seconds.
2. **Negative values delay execution.** A return value of -60 delays the function run by 60 seconds relative to its normal queue position.
3. **Values are clipped to bounds.** Return values outside the account's range (default -600 to 600) are automatically clipped to the maximum or minimum bound.
4. **Invalid expressions evaluate to 0.** If the CEL expression is malformed or errors at runtime, the priority defaults to 0 (no adjustment).
5. **Not compatible with `batchEvents`.** Priority and batch event processing cannot be used together on the same function.
6. **Requires a backlog to be effective.** Priority only reorders runs within an existing queue. Without a flow control option (concurrency, throttle) that causes runs to queue, all runs execute immediately and priority has no observable effect.

### HogCaster Applicability

**HogCaster v1.0 does not use `priority`.** HogCaster is single-tenant, so there is no per-customer differentiation that would benefit from priority ordering. All broadcast sends are equally important.

Potential future use case (v2+ multi-tenant):
- If HogCaster supports multiple organizations, `priority` could ensure paying customers' broadcasts are processed ahead of free-tier broadcasts when the `send-batch` queue has a backlog due to throttling.

## Error Handling and Retry Behavior

### Error Types

| Error Type | Use Case | Example |
|------------|----------|---------|
| NonRetriableError | Permanent failure, invalid data | Broadcast not found, invalid API key, idempotency key collision, `step.invoke()` failure |
| RetryAfterError | Rate limits, temporary unavailability | Resend 429, PostHog 503 |
| StepError (SDK v3.12.0+) | Step-level try/catch after retries exhausted | Catching a failed API step to run a fallback |
| Regular Error | Transient failures | Network timeout, DB connection, concurrent idempotent request |

### Attempt Counter Reset Behavior

The `attempt` counter available in the handler context (`async ({ attempt }) => ...`) indicates the current attempt number for the **currently executing step**, not the overall function run.

- **Resets on Step Completion:** When a step completes successfully, the `attempt` counter resets to 0 for the next step.
- **Independent Retry Budgets:** Each `step.run()` has its own independent retry budget (default 4 retries). A failure in step 3 does not consume retries from step 1 or 2.
- **Backoff Calculation:** Exponential backoff is calculated based on the current step's attempt count.

This behavior ensures that a transient failure in a late stage of a long workflow doesn't cause the entire function to fail immediately due to exhausted retries from earlier transient failures.

### Idempotency Error Handling Strategy

The `send-batch` function must handle three specific idempotency error types returned by the Resend client. These errors indicate issues with the idempotency key used to prevent duplicate sends during retries. Proper handling prevents infinite retry loops for non-retryable issues while allowing safe retries for temporary conflicts.

**Error Classification:**

| Resend Error Code | HTTP Status | Meaning | Retry Strategy | Inngest Error Type |
|-------------------|-------------|---------|----------------|-------------------|
| `IDEMPOTENCY_KEY_INVALID` | 400 | Idempotency key format is invalid (must be 1-256 characters) | **Fail-fast** — Indicates a bug in key generation logic | `NonRetriableError` |
| `IDEMPOTENT_REQUEST_MISMATCH` | 409 | Same idempotency key was used with a different request payload | **Fail-fast** — Indicates a serious bug in key generation (collision) | `NonRetriableError` |
| `CONCURRENT_IDEMPOTENT_REQUEST` | 409 | A request with the same idempotency key is currently being processed by Resend | **Retry with backoff** — Temporary conflict, safe to retry | `Error` (Inngest will retry) |

**Implementation Notes:**

1. **`IDEMPOTENCY_KEY_INVALID`** — This error indicates the key format is invalid (e.g., empty string, exceeds 256 characters). Since HogCaster generates keys with the format `${broadcastId}-batch-${batchIndex}`, this error indicates a bug in the broadcast or batch index generation. Throw `NonRetriableError` to fail immediately and alert the team.

2. **`IDEMPOTENT_REQUEST_MISMATCH`** — This error occurs when the same idempotency key is reused with a different payload. Since HogCaster uses deterministic keys per batch (`${broadcastId}-batch-${batchIndex}`), this should never happen unless there's a bug in the fan-out logic or broadcast ID generation. Throw `NonRetriableError` to fail immediately and investigate.

3. **`CONCURRENT_IDEMPOTENT_REQUEST`** — This error indicates Resend is still processing a previous request with the same idempotency key. This can happen if Inngest retries a batch send while Resend is still processing the original request. Throw a regular `Error` to let Inngest retry with exponential backoff. The next retry will likely succeed after Resend completes the first request.

**Relationship to Resend Client:**

The Resend client (see `resend-client.md`) surfaces these errors as structured `ResendError` objects with a `code` field. The `send-batch` function checks `error.code` first before falling back to raw HTTP status codes. This ensures consistent error handling regardless of whether the Resend client wraps the error or passes it through.

**Why These Errors Matter:**

- **Without proper handling**, `IDEMPOTENCY_KEY_INVALID` and `IDEMPOTENT_REQUEST_MISMATCH` would cause infinite retries since they're permanent failures.
- **Without proper handling**, `CONCURRENT_IDEMPOTENT_REQUEST` would fail the batch immediately instead of safely retrying after the first request completes.
- **Idempotency keys are critical** for safe retries in distributed systems — mishandling these errors could lead to duplicate sends or failed broadcasts.

### RetryAfterError Constructor

The `RetryAfterError` class provides fine-grained control over retry timing, useful for respecting external API rate limits or handling temporary service unavailability.

**Constructor Signature:**
```typescript
RetryAfterError(message: string, delay: number | string | Date, options?: { cause?: Error })
```

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `message` | `string` | Error message describing why the retry is needed |
| `delay` | `number \| string \| Date` | When to retry: milliseconds (number), duration string (e.g., `"30m"`, `"1h"`), or absolute Date |
| `options` | `{ cause?: Error }` | Optional error chaining for debugging |

**Examples:**

```typescript
// Using number (milliseconds)
throw new RetryAfterError(
  'Rate limited by external API',
  60000  // Retry after 60 seconds
);

// Using string (duration)
throw new RetryAfterError(
  'Service temporarily unavailable',
  '30m'  // Retry after 30 minutes
);

// Using Date (absolute time)
const retryAt = new Date(Date.now() + 60000);
throw new RetryAfterError(
  'Rate limited by Resend',
  retryAt
);

// With error chaining
throw new RetryAfterError(
  'Rate limited by external API',
  new Date(Date.now() + parseInt(retryAfter) * 1000),
  { cause: new Error(`Status ${response.status}`) }
);
```

**Common Use Cases:**

- **API Rate Limits**: Parse `Retry-After` header from 429 responses and use Date or number
- **Service Maintenance**: Use duration strings for known maintenance windows
- **Exponential Backoff**: Calculate delay based on attempt count

### StepError and Step-Level Try/Catch (SDK v3.12.0+)

When a `step.run()` call is wrapped in a try/catch block, the step still retries internally (using the function's `retries` config) before the error propagates to the catch block. Once all retries for that step are exhausted, the caught error is a `StepError` instance — not the original thrown error. `StepError` includes a `stepId` property identifying which step failed.

**`StepError` Properties:**

| Property | Type | Description |
|----------|------|-------------|
| `stepId` | `string` | The ID of the step that failed (matches the first argument to `step.run()`) |
| `message` | `string` | Error message from the underlying failure |

**Import:**

```typescript
import { StepError } from 'inngest';
```

**Example: Fallback on step failure**

```typescript
export const resilientSend = inngest.createFunction(
  { id: 'resilient-send', retries: 3 },
  { event: 'email/send' },
  async ({ event, step }) => {
    let result;

    try {
      result = await step.run('send-via-primary', async () => {
        return await primaryProvider.send(event.data);
      });
    } catch (error) {
      // Executes only after all 3 retries for 'send-via-primary' are exhausted.
      // `error` is a StepError, not the original provider error.
      if (error instanceof StepError) {
        console.error(`Step "${error.stepId}" failed: ${error.message}`);
      }

      // Fallback to a different path
      result = await step.run('handle-primary-failure', async () => {
        await db.sends.markFailed(event.data.id, error.message);
        return { ok: false };
      });
    }

    return result;
  }
);
```

**Key behaviors:**
- The catch block only runs after **all retries** for that step are exhausted — it does not catch individual attempt failures
- Each step wrapped in try/catch has its own independent retry counter
- If the catch block itself contains a `step.run()`, that step gets its own retries
- Without try/catch, a step failure (after retries) fails the entire function and triggers `onFailure`

**HogCaster usage:** HogCaster uses `onFailure` handlers rather than step-level try/catch because failure at any step in `send-batch` requires the same completion-tracking logic (incrementing `batches_completed`, updating stats). Step-level try/catch would be useful in future scenarios where a non-critical step can be skipped without failing the entire function.

### Resend Idempotency Error Handling

When using idempotency keys with Resend's API (as HogCaster does for all batch sends), Resend may return specific error responses that require different retry strategies than standard API errors. These errors are surfaced by the Resend client and must be handled appropriately in Inngest functions to avoid wasted retries or failed broadcasts.

**Error Types and Retry Strategies:**

| Resend Error Type | HTTP Status | Meaning | Inngest Error Type | Retry Strategy |
|-------------------|-------------|---------|-------------------|----------------|
| `invalid_idempotency_key` | 400 | Idempotency key format is invalid (must be 1-256 characters) | `NonRetriableError` | **Fail-fast** — Indicates a bug in key generation logic |
| `invalid_idempotent_request` | 409 | Same idempotency key was used with a different request payload | `NonRetriableError` | **Fail-fast** — Indicates a serious bug (key collision) |
| `concurrent_idempotent_requests` | 409 | A request with the same idempotency key is currently being processed | Regular `Error` | **Retry with backoff** — Temporary conflict, safe to retry |

**Handling in Inngest Functions:**

The Resend client surfaces these errors as `ResendError` instances with specific error codes (see [Resend Client Spec](./resend-client.md#idempotency-error-handling) for details). Inngest functions should detect these errors and use the appropriate Inngest error type:

```typescript
// In send-batch function, send-emails step
const sendResult = await step.run('send-emails', async () => {
  const resend = createResendClient(resendConnection.apiKey);

  try {
    const result = await resend.batch.send(emails, {
      idempotencyKey: `${broadcastId}-batch-${batchIndex}`,
    });

    // Parse success/failure responses
    // ...

    return { ok: true, successes, failures };
  } catch (error: any) {
    // Handle rate limiting
    if (error.statusCode === 429) {
      const retryAfter = error.headers?.['retry-after'] || 60;
      throw new RetryAfterError(
        'Rate limited by Resend',
        new Date(Date.now() + parseInt(retryAfter) * 1000)
      );
    }

    // Handle idempotency errors (critical for correct retry behavior)
    if (error.code === 'IDEMPOTENCY_KEY_INVALID') {
      // Fail-fast: Key format is invalid (1-256 chars required)
      // This indicates a bug in key generation logic
      throw new NonRetriableError(
        `Invalid idempotency key format: ${error.message}`
      );
    }

    if (error.code === 'IDEMPOTENT_REQUEST_MISMATCH') {
      // Fail-fast: Same key used with different payload
      // This indicates a serious bug — key collision between different broadcasts
      throw new NonRetriableError(
        `Idempotency key collision detected: ${error.message}`
      );
    }

    if (error.code === 'CONCURRENT_IDEMPOTENT_REQUEST') {
      // Retry: Temporary conflict, Resend is still processing the first request
      // Let Inngest handle retry with exponential backoff
      // This is safe because the key is the same and the payload is identical
      throw new Error(
        `Concurrent idempotent request, will retry: ${error.message}`
      );
    }

    // Handle auth errors (fail-fast)
    if (error.statusCode === 400 || error.statusCode === 401) {
      throw new NonRetriableError(`Resend API error: ${error.message}`);
    }

    // All other errors: let Inngest retry (transient failures)
    throw error;
  }
});
```

**Key Points:**

1. **`invalid_idempotency_key` and `invalid_idempotent_request` are non-retryable** — These indicate bugs in application logic (invalid key format or key collision). Retrying will not fix them. Use `NonRetriableError` to fail immediately and trigger the `onFailure` handler.

2. **`concurrent_idempotent_requests` is retryable** — This is a temporary race condition where two requests with the same key arrived nearly simultaneously. Resend is still processing the first request. Throwing a regular `Error` allows Inngest to retry with exponential backoff, which will succeed once the first request completes.

3. **Idempotency keys must be deterministic** — HogCaster uses `${broadcastId}-batch-${batchIndex}` for batch requests. This format ensures retries use the same key, making concurrent requests safe (Resend deduplicates them). If keys were random, concurrent retries would create duplicate sends.

4. **Monitor for key format errors** — If `invalid_idempotency_key` errors occur in production, it indicates a bug in key generation. Keys must be 1-256 characters. The current format (`${broadcastId}-batch-${batchIndex}`) is well within this limit assuming UUIDs for `broadcastId`.

5. **Key collision detection** — If `invalid_idempotent_request` errors occur, it means the same idempotency key was used for two different payloads (different broadcasts or batches). This is a critical bug that must be investigated immediately.

See [Resend Client Spec](./resend-client.md#idempotency-error-handling) for the full error mapping table and additional handling guidance.

## Idempotency and Retry Safety

HogCaster uses a layered idempotency strategy for broadcast sends. Inngest provides native mechanisms at multiple levels, with application-level DB checks as defense-in-depth.

### Inngest-Native Idempotency

**1. Event-level `id` field** — Every event sent via `step.sendEvent()` or `inngest.send()` includes a deterministic `id`. Inngest deduplicates events with the same `id` within a 24-hour window, preventing duplicate function executions. Example: `id: 'broadcast-send-batch-${broadcastId}-${batchIndex}'`.

**2. Function-level `idempotency` config** — The `send-broadcast` function uses `idempotency: 'event.data.broadcastId'`, a CEL expression that derives a dedup key from event data. This ensures only one execution per broadcast per 24-hour window. Equivalent to `rateLimit: { key: 'event.data.broadcastId', limit: 1, period: '24h' }`.

**3. `step.run()` memoization** — Completed steps are not re-executed when Inngest retries a function. If a function fails at step 5, steps 1–4 return their memoized results on retry.

**4. Concurrency limits** — `concurrency: { limit: 1, key: 'event.data.broadcastId', scope: 'fn' }` prevents parallel execution of the same broadcast, eliminating race conditions between concurrent executions.

### Application-Level Idempotency (Defense-in-Depth)

**5. `broadcast_sends` DB idempotency** — Each `broadcast_sends` insert uses an idempotency key of `${broadcastId}-${email}` to prevent duplicate records. The database uses `ON CONFLICT (idempotency_key) DO NOTHING` so re-inserting the same send is a no-op. This catches any duplicates that slip through the Inngest-native layers.

### Stats Compensation on Failure

The `onFailure` handler for `send-batch` checks how many sends were already recorded before counting the remainder as failures. This prevents double-counting when a batch partially succeeds (some emails sent) before the function fails on a later step.

### Broadcast Completion Tracking

The orchestrator (`send-broadcast`) does **not** mark the broadcast as `sent` after fanning out, because `step.sendEvent` is fire-and-forget — the orchestrator has no way to know when batch functions complete.

Instead, each `send-batch` function atomically increments `batches_completed` on the broadcast. The last batch to complete (where `batches_completed >= total_batches`) marks the broadcast as `sent`. The `onFailure` handler also increments `batches_completed` so failed batches don't block broadcast completion.

## Webhook Event Processing

### Architecture Decision: Synchronous Webhook Handling

> **Architectural Decision:** Resend webhooks are received at `POST /api/webhooks/resend` and processed synchronously. They are NOT routed through Inngest Cloud webhooks. Rationale: lower latency, simpler debugging, subscription safety requires synchronous updates.

Resend webhook events (bounces, complaints, delivery status updates) are processed **synchronously** in the webhook handler — they do NOT go through Inngest. This is an intentional design choice, not a gap.

#### Why Webhooks Bypass Inngest

| Concern | Synchronous (chosen) | Via Inngest |
|---------|---------------------|-------------|
| **Latency** | Immediate DB update on receipt | Added queue latency before subscription state changes |
| **Complexity** | Simple: verify → process → respond | Extra layer: verify → emit event → process in function |
| **Subscription safety** | Bounced/complained status updated before next send can occur | Race condition: send could happen before Inngest processes the bounce |
| **Retries** | Resend retries failed webhooks automatically (returns 500) | Inngest retries are redundant — Resend already handles this |

#### Flow

```
Resend → POST /api/webhooks/resend
  → Verify HMAC signature (synchronous)
  → Deduplicate via webhook_events table (synchronous)
  → Update subscription status in DB (synchronous)
  → Capture PostHog analytics event (fire-and-forget, async)
  → Return 200
```

The webhook processor handles the critical path (signature verification, deduplication, subscription updates) synchronously to guarantee consistency. PostHog event capture is fire-and-forget since it's analytics-only and doesn't affect send safety.

#### Future Consideration

If v2+ needs complex asynchronous reactions to webhook events (e.g., triggering re-engagement campaigns on bounce, notifying external systems), the webhook processor can emit application-level Inngest events _after_ completing synchronous processing:

```typescript
// After synchronous processing is complete
await inngest.send({
  name: 'webhook/email.bounced',
  data: { email, bounceType, broadcastId },
});
```

This preserves the synchronous safety guarantees while enabling async downstream workflows.

See [Webhook Processor Spec](./webhook-processor.md) for implementation details.

## Progress Tracking

### Incremental Stats Updates

Each batch updates stats independently using the `hogcaster_increment_broadcast_stats` SQL function for atomicity.

### Progress API

```typescript
async function getProgress(broadcastId: string) {
  const broadcast = await db.broadcasts.get(broadcastId);

  return {
    broadcastId,
    status: broadcast.status,
    total: broadcast.total_recipients,
    sent: broadcast.stats_sent,
    failed: broadcast.stats_failed,
    percentComplete: Math.round(
      ((broadcast.stats_sent + broadcast.stats_failed) /
        broadcast.total_recipients) *
        100
    ),
  };
}
```

## Usage Examples

### Triggering a Broadcast Send

```typescript
import { inngest } from '@/inngest/client';

// From API route
export async function handleSendBroadcast(broadcastId: string) {
  await db.broadcasts.update(broadcastId, { status: 'sending' });

  await inngest.send({
    id: `broadcast-send-${broadcastId}`,  // 24h event dedup
    name: 'broadcast/send',
    data: { broadcastId },
  });

  return { status: 'sending' };
}
```

### Registering Functions with Inngest

```typescript
// src/inngest/index.ts
import { serve } from 'inngest/bun'; // Use Bun adapter
import { inngest } from '@/inngest/client';
import { sendBroadcast, sendBatch } from '@/inngest/functions';

export const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch],
});
```

### Local Development

Run the Inngest dev server to enable local function execution and testing:

```bash
npx inngest-cli@latest dev
```

The Inngest dev server runs at `http://localhost:8288` and automatically discovers functions served at `/api/inngest`.

#### Integrating with Bun.serve

For local development, mount the Inngest handler in your Bun.serve application.

**Recommended: Using the `routes` pattern**

```typescript
// src/index.ts
import { inngestHandler } from '@/inngest';

Bun.serve({
  port: process.env.PORT || 3000,
  routes: {
    '/api/inngest': inngestHandler,
  },
  // Optional: handle other routes with a fetch handler
  async fetch(req) {
    // Handle non-Inngest routes here
    return new Response('Not Found', { status: 404 });
  },
});
```

This pattern uses Bun.serve's built-in `routes` property to map the `/api/inngest` path directly to the Inngest handler. The `routes` option provides cleaner routing without manual URL matching.

**Alternative: Manual fetch handler**

If you need more control over routing logic, you can use manual URL matching:

```typescript
// src/index.ts
import { inngestHandler } from '@/inngest';

Bun.serve({
  port: process.env.PORT || 3000,
  async fetch(req) {
    const url = new URL(req.url);

    // Mount Inngest at /api/inngest
    if (url.pathname.startsWith('/api/inngest')) {
      return inngestHandler(req);
    }

    // Handle other routes
    return router.handle(req);
  },
});
```

This pattern gives you full control over the request routing logic and allows for more complex routing scenarios.

## Vercel Deployment

### Entry Point

The Inngest serve handler is exposed at `api/inngest.ts` using the Bun adapter (not the Next.js adapter).

First, create the serve handler in your source directory:

```typescript
// src/inngest/index.ts
import { serve } from 'inngest/bun';
import { inngest } from '@/inngest/client';
import { sendBroadcast, sendBatch } from '@/inngest/functions';

export const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch],
});
```

Then create a Vercel-compatible entry point that wraps the handler:

```typescript
// api/inngest.ts (Vercel serverless function entry point)
import { inngestHandler } from '../src/inngest';

export default async function handler(req: Request) {
  const url = new URL(req.url);

  // Route Inngest requests to the handler
  if (url.pathname.startsWith('/api/inngest')) {
    return inngestHandler(req);
  }

  // For Vercel, this endpoint is dedicated to Inngest
  return new Response('Not Found', { status: 404 });
}
```

### Environment Variables

| Variable | Purpose | Source |
|----------|---------|--------|
| `INNGEST_EVENT_KEY` | Authenticates event sends from the app to Inngest Cloud | Inngest Dashboard → Settings → Event Keys |
| `INNGEST_SIGNING_KEY` | Secures the serve endpoint (Inngest verifies requests) | Inngest Dashboard → Settings → Signing Keys |

### Vercel Function Timeout

Set `maxDuration: 30` in `vercel.json` for the API function. This applies to the Inngest serve handler (registration/sync requests) and API routes. Inngest functions themselves run on Inngest Cloud with a 300s timeout, not constrained by Vercel's limit.

### Registration URL

After deployment, register the serve endpoint in Inngest Cloud:

```
https://<your-app-url>/api/inngest
```

Inngest uses `PUT /api/inngest` to sync function definitions on deployment.

## Testing

### Mock Patterns

```typescript
describe('sendBroadcast', () => {
  it('fans out to batch sends', async () => {
    const broadcast = createTestBroadcast({ status: 'sending' });
    const recipients = createTestRecipients(250); // Will create 3 batches

    mockDb.broadcasts.get.mockResolvedValue(broadcast);
    mockPosthog.getAllCohortMembers.mockResolvedValue(recipients);
    mockSubscriptions.filterSubscribed.mockResolvedValue({
      subscribed: recipients,
    });

    await sendBroadcast.handler({
      event: {
        name: 'broadcast/send',
        data: { broadcastId: broadcast.id },
      },
      step: mockInngest.step,
    });

    expect(mockInngest.step.sendEvent).toHaveBeenCalledWith(
      'fan-out-batches',
      expect.arrayContaining([
        expect.objectContaining({
          name: 'broadcast/send-batch',
          data: expect.objectContaining({ batchIndex: 0 }),
        }),
      ])
    );
  });

  it('marks broadcast as sent on empty cohort', async () => {
    const broadcast = createTestBroadcast({ status: 'sending' });

    mockDb.broadcasts.get.mockResolvedValue(broadcast);
    mockSubscriptions.filterSubscribed.mockResolvedValue({ subscribed: [] });

    const result = await sendBroadcast.handler({
      event: {
        name: 'broadcast/send',
        data: { broadcastId: broadcast.id },
      },
      step: mockInngest.step,
    });

    expect(result).toEqual({ sent: 0, batches: 0 });
    expect(mockDb.broadcasts.update).toHaveBeenCalledWith(
      broadcast.id,
      expect.objectContaining({ status: 'sent' })
    );
  });
});
```

## Dependencies

- `inngest` - Inngest SDK
- Database client
- PostHog client
- Resend client
- Subscription manager
- Email renderer

## See Also

- [Broadcast Manager Spec](./broadcast-manager.md) - Initiates broadcast sends
- [Resend Client Spec](./resend-client.md) - Email sending API
- [PostHog Client Spec](./posthog-client.md) - Cohort fetching and event capture
- [Subscription Manager Spec](./subscription-manager.md) - Recipient filtering
- [Email Renderer Spec](./email-renderer.md) - Template rendering
- [Inngest Research](../../research/inngest.md) - Background patterns and API reference
- [Observability Spec](../ops/observability.md) - Purge job and alerting

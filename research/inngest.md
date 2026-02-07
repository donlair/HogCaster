# Inngest API Research

This document covers the key features of Inngest for building durable, event-driven workflows with a focus on email processing use cases.

## Table of Contents

1. [Function Definitions and Triggers](#1-function-definitions-and-triggers)
2. [Fan-out Patterns for Batch Operations](#2-fan-out-patterns-for-batch-operations)
3. [Retry and Error Handling](#3-retry-and-error-handling)
4. [Rate Limiting with rateLimit Option](#4-rate-limiting-with-ratelimit-option)
5. [Resend Integration Patterns](#5-resend-integration-patterns)
6. [Webhook Endpoint Pattern for Vercel](#6-webhook-endpoint-pattern-for-vercel)
7. [Step Functions for Orchestration](#7-step-functions-for-orchestration)
8. [Bun.serve Integration Pattern](#8-bunserve-integration-pattern)
9. [Event Sequencing](#9-event-sequencing)
10. [Parent-Child Completion Tracking](#10-parent-child-completion-tracking)
11. [Bun Request Body Handling](#11-bun-request-body-handling)
12. [Subscription Filtering Pre-Fan-Out](#12-subscription-filtering-pre-fan-out)
13. [Function Cancellation with cancelOn](#13-function-cancellation-with-cancelon)

---

## 1. Function Definitions and Triggers

### Creating Functions

Inngest functions are created using `inngest.createFunction()` with three arguments:

1. **Configuration object** - Function settings (id, retries, concurrency, etc.)
2. **Trigger** - What initiates the function (event or cron)
3. **Handler** - The async function containing your logic

```typescript
import { Inngest } from "inngest";

const inngest = new Inngest({ id: "my-app" });

export const myFunction = inngest.createFunction(
  {
    id: "send-welcome-email",      // Required: unique identifier
    name: "Send Welcome Email",    // Optional: display name in UI
    retries: 4,                    // Optional: default is 4
  },
  { event: "user/created" },       // Trigger configuration
  async ({ event, step }) => {
    // Function logic here
    return { success: true };
  }
);
```

### Event Triggers

Events are the primary way to trigger functions. Key properties:

```typescript
// Basic event trigger
{ event: "app/user.created" }

// With event filtering using CEL expressions
{
  event: "app/order.placed",
  if: "event.data.total > 100"  // Only trigger for orders over $100
}
```

**Event Naming Conventions:**
- Use Object-Action pattern: `account.created`, `account.updated`, `account.deleted`
- Use past-tense verbs: `uploaded`, `paid`, `completed`, `sent`
- Prefix with domain: `app/user.created`, `billing/invoice.paid`

### Multiple Triggers

Functions support up to 10 unique triggers:

```typescript
inngest.createFunction(
  { id: "sync-data" },
  [
    { event: "app/data.updated" },
    { event: "app/data.imported" },
    { cron: "0 0 * * *" }  // Also run daily at midnight
  ],
  async ({ event, step }) => {
    // Handler logic
  }
);
```

### Cron/Scheduled Triggers

```typescript
inngest.createFunction(
  { id: "daily-report" },
  { cron: "0 9 * * *" },  // Every day at 9 AM UTC
  async ({ step }) => {
    // Generate and send daily report
  }
);
```

### Handler Arguments

The handler receives a context object with these properties:

| Argument | Description |
|----------|-------------|
| `event` | The triggering event payload |
| `events` | Array of events when using `batchEvents` |
| `step` | Step methods for orchestration |
| `runId` | Unique identifier for this execution |
| `attempt` | Zero-indexed retry counter (resets to 0 after each successful step) |
| `logger` | Logging interface (info, warn, error, debug) |

---

## 2. Fan-out Patterns for Batch Operations

Fan-out enables processing multiple items in parallel by triggering multiple functions from a single event or sending events in batches.

### Pattern 1: Multiple Functions, Same Trigger

Define multiple functions that listen to the same event:

```typescript
// Function 1: Send welcome email
export const sendWelcomeEmail = inngest.createFunction(
  { id: "send-welcome-email" },
  { event: "app/user.signup" },
  async ({ event, step }) => {
    await step.run("send-email", async () => {
      return await resend.emails.send({
        to: event.data.email,
        subject: "Welcome!",
        // ...
      });
    });
  }
);

// Function 2: Create Stripe trial (runs in parallel with above)
export const startStripeTrial = inngest.createFunction(
  { id: "start-stripe-trial" },
  { event: "app/user.signup" },
  async ({ event, step }) => {
    await step.run("create-trial", async () => {
      return await stripe.subscriptions.create({
        customer: event.data.stripeCustomerId,
        trial_period_days: 14,
        // ...
      });
    });
  }
);
```

### Pattern 2: Send Events in Batches for Fan-out

For processing many items, send events in batches to trigger parallel function runs:

```typescript
// Parent function that fans out to child functions
export const processAllUsers = inngest.createFunction(
  { id: "process-all-users" },
  { cron: "0 0 * * *" },  // Daily
  async ({ step }) => {
    // Step 1: Load all items to process
    const users = await step.run("fetch-users", async () => {
      return await db.users.findMany({ where: { needsProcessing: true } });
    });

    // Step 2: Send events for each user (triggers parallel processing)
    await step.sendEvent(
      "fan-out-events",
      users.map((user) => ({
        name: "app/user.process",
        data: { userId: user.id },
      }))
    );

    return { processed: users.length };
  }
);

// Child function that processes individual users
export const processUser = inngest.createFunction(
  { id: "process-single-user" },
  { event: "app/user.process" },
  async ({ event, step }) => {
    // Each user processed independently with own retries
    await step.run("process", async () => {
      return await processUserData(event.data.userId);
    });
  }
);
```

**Important:** Inngest supports batch payloads up to 512KB.

### Pattern 3: Step Parallelism Within a Function

Run multiple steps in parallel within a single function using `Promise.all()`:

```typescript
export const postPaymentFlow = inngest.createFunction(
  { id: "post-payment-flow" },
  { event: "stripe/charge.created" },
  async ({ event, step }) => {
    // Create steps without awaiting
    const sendEmail = step.run("confirmation-email", async () => {
      return await sendConfirmationEmail(event.data.email);
    });

    const updateUser = step.run("update-user", async () => {
      return await db.updateUserWithCharge(event.data);
    });

    const createInvoice = step.run("create-invoice", async () => {
      return await createInvoiceRecord(event.data);
    });

    // Await all steps together for parallel execution
    const [emailResult, userResult, invoiceResult] = await Promise.all([
      sendEmail,
      updateUser,
      createInvoice,
    ]);

    return { emailResult, userResult, invoiceResult };
  }
);
```

### When to Use Each Pattern

| Pattern | Use Case | Limits |
|---------|----------|--------|
| Multiple functions, same trigger | Different logic paths for same event | No documented hard limit |
| step.sendEvent fan-out | Process many items with independent retries | Up to 5,000 events per request (512KB default payload limit) |
| Step parallelism | Related parallel tasks in one function | Max 1,000 steps |

---

## 3. Retry and Error Handling

### Default Retry Behavior

- Functions retry up to **4 times** by default (5 total attempts)
- Retries use **exponential backoff with jitter**
- Each `step.run()` has its own independent retry counter

### Attempt Counter Reset Behavior

The `attempt` counter in the handler context resets when steps complete, not just at function start. This means:

1.  **Per-Step Counting:** The `attempt` variable reflects the retry count for the *currently executing step*.
2.  **Reset on Success:** Once a step successfully completes, `attempt` resets to 0 for the next step.
3.  **Independent Budgets:** A failure in a later step has a fresh set of retries, unaffected by any retries used in previous steps.

### Configuring Retries

```typescript
inngest.createFunction(
  {
    id: "important-task",
    retries: 10,  // More retries for critical operations
  },
  { event: "app/critical.event" },
  async ({ event, step, attempt }) => {
    console.log(`Attempt ${attempt + 1}`);  // attempt is zero-indexed
    // ...
  }
);

// Disable retries entirely
inngest.createFunction(
  {
    id: "no-retry-task",
    retries: 0,
  },
  { event: "app/one-shot.event" },
  async ({ event }) => {
    // Only runs once, no retries
  }
);
```

### Attempt Counter Reset

The `attempt` counter in the handler context tracks the number of retries for the *current* execution phase.

**Important:** The `attempt` counter **resets to 0** whenever a step (e.g., `step.run()`, `step.sleep()`, `step.waitForEvent()`) completes successfully.

This occurs because Inngest checkpoints the function's state after each successful step. If the function fails after a step has completed, it will resume from the last successful checkpoint with a fresh retry budget for the next part of the function.

### Special Error Types

#### NonRetriableError

Immediately fail without using remaining retries:

```typescript
import { NonRetriableError } from "inngest";

export const processPayment = inngest.createFunction(
  { id: "process-payment" },
  { event: "payment/requested" },
  async ({ event, step }) => {
    await step.run("validate-user", async () => {
      const user = await db.users.find(event.data.userId);
      if (!user) {
        // Don't retry - user doesn't exist
        throw new NonRetriableError("User not found", {
          cause: new Error(`userId: ${event.data.userId}`),
        });
      }
      return user;
    });
  }
);
```

#### RetryAfterError

Control retry timing (useful for rate limits). The constructor accepts `(message, delay, options?)` where `delay` can be a `number` (milliseconds), `string` (e.g., `"30m"`), or `Date`, and the optional third parameter supports `{ cause }`:

```typescript
import { RetryAfterError } from "inngest";

export const callExternalApi = inngest.createFunction(
  { id: "call-external-api" },
  { event: "api/request" },
  async ({ event, step }) => {
    await step.run("api-call", async () => {
      const response = await fetch("https://api.example.com/data");

      if (response.status === 429) {
        const retryAfter = response.headers.get("Retry-After") || "60";
        // delay accepts: number (ms), string (e.g. "30m"), or Date
        throw new RetryAfterError(
          "Rate limited by external API",
          new Date(Date.now() + parseInt(retryAfter) * 1000),
          { cause: new Error(`Status ${response.status}`) }
        );
      }

      return response.json();
    });
  }
);
```

### Failure Handlers

Handle final failures after all retries are exhausted:

```typescript
inngest.createFunction(
  {
    id: "send-notification",
    retries: 3,
    onFailure: async ({ error, event, step }) => {
      // This runs as a separate function after all retries fail.
      // NOTE: `event` here is the `inngest/function.failed` system event,
      // NOT the original triggering event. Access the original at `event.data.event`.
      await step.run("notify-team", async () => {
        await slack.send({
          channel: "#alerts",
          text: `Function failed: ${error.message}`,
        });
      });

      await step.run("log-failure", async () => {
        await db.failures.create({
          eventId: event.id,
          error: error.message,
          timestamp: new Date(),
        });
      });
    },
  },
  { event: "notification/send" },
  async ({ event, step }) => {
    // Main function logic
  }
);
```

### Step-Level Error Handling (SDK v3.12.0+)

Wrap steps in try/catch to handle errors without failing the function. The caught error is a `StepError` instance (imported from `inngest`) with a `stepId` property identifying which step failed. The catch block only executes after all retries for that step are exhausted.

```typescript
import { StepError } from "inngest";

export const robustWorkflow = inngest.createFunction(
  { id: "robust-workflow" },
  { event: "workflow/start" },
  async ({ event, step }) => {
    let primaryResult;

    try {
      primaryResult = await step.run("primary-service", async () => {
        return await callPrimaryService(event.data);
      });
    } catch (error) {
      // Primary failed after all retries, try fallback.
      // `error` is a StepError with `stepId` property (e.g., "primary-service").
      if (error instanceof StepError) {
        console.error(`Step "${error.stepId}" failed: ${error.message}`);
      }
      primaryResult = await step.run("fallback-service", async () => {
        return await callFallbackService(event.data);
      });
    }

    return primaryResult;
  }
);
```

---

## 4. Rate Limiting with rateLimit Option

Inngest provides two mechanisms for controlling execution frequency: **rate limiting** (lossy) and **throttling** (queued).

### Rate Limiting (rateLimit)

Rate limiting enforces a hard cap on function executions. **Excess function runs are skipped** (events are still stored by Inngest), not queued.

```typescript
inngest.createFunction(
  {
    id: "sync-company-data",
    rateLimit: {
      limit: 1,           // Maximum executions
      period: "4h",       // Time window (max 24h)
      key: "event.data.company_id",  // Per-company rate limit
    },
  },
  { event: "intercom/company.updated" },
  async ({ event, step }) => {
    // Runs at most once per 4 hours per company
    await step.run("sync", async () => {
      return await syncCompanyData(event.data.company_id);
    });
  }
);
```

**Rate Limit Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | number | Max executions in the period |
| `period` | string | Time window (1s to 24h) |
| `key` | string | Optional CEL expression for per-value limits |

**How GCRA Works:**

With `limit: 10` and `period: "60m"`, the system creates 6-minute buckets. Each event consumes one allocation; subsequent events in that bucket window are ignored.

### Throttling (throttle)

Throttling queues excess executions instead of discarding them. Use this when **all events must be processed** but you need to respect API rate limits.

```typescript
inngest.createFunction(
  {
    id: "ai-summary",
    throttle: {
      limit: 10,          // Runs per period
      period: "1m",       // Time window (1s to 7d)
      burst: 5,           // Additional runs allowed in burst
      key: "event.data.user_id",  // Per-user throttle
    },
  },
  { event: "ai/summary.requested" },
  async ({ event, step }) => {
    // Max 15 runs per minute per user (10 limit + 5 burst)
    // Excess runs are queued, not discarded
    await step.run("generate-summary", async () => {
      return await openai.chat.completions.create({
        // ...
      });
    });
  }
);
```

**Throttle Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | number | Runs allowed to start in the period |
| `period` | string | Time window (1s to 7d) |
| `burst` | number | Additional runs beyond limit in a single window |
| `key` | string | Optional expression for per-value throttling |

### Comparison: Rate Limiting vs Throttling

| Feature | Rate Limiting | Throttling |
|---------|---------------|------------|
| Excess runs | Skipped (events still stored) | Queued |
| Use case | Abuse prevention, deduplication | API rate limits |
| Data loss | Yes (function runs skipped) | No (all processed) |
| Best for | Reducing sync frequency | Smoothing traffic spikes |

### Practical Example: Email Sending with Rate Limits

```typescript
// Match Resend's rate limits: 10 emails/second
inngest.createFunction(
  {
    id: "send-marketing-email",
    throttle: {
      limit: 10,
      period: "1s",
    },
  },
  { event: "email/marketing.send" },
  async ({ event, step }) => {
    await step.run("send", async () => {
      return await resend.emails.send({
        to: event.data.email,
        subject: event.data.subject,
        html: event.data.html,
      });
    });
  }
);
```

---

## 5. Resend Integration Patterns

### Setting Up Resend Webhooks with Inngest

**Step 1: Create Inngest Webhook**

In Inngest Cloud, go to Manage > Webhooks > Create Webhook.

**Step 2: Add Transform Function**

The transform function receives 4 parameters and returns an Inngest event object:

```javascript
// Full signature: transform(evt, headers, queryParams, raw)
//   evt         - parsed JSON body of the incoming webhook request
//   headers     - request headers (object)
//   queryParams - URL query parameters (object)
//   raw         - raw request body string (useful for signature verification)
//
// Return object fields:
//   name (required) - Inngest event name
//   data (required) - event data payload
//   id   (optional) - deduplication key; duplicate IDs are ignored within 24h
//   ts   (optional) - explicit event timestamp (ms since epoch); defaults to time received

function transform(evt, headers = {}, queryParams = {}, raw = '') {
  return {
    name: `resend/${evt.type}`,
    data: evt.data,
  };
}
```

To use the `raw` body for signature verification inside the Inngest function:

```javascript
function transform(evt, headers = {}, queryParams = {}, raw = '') {
  return {
    name: `resend/${evt.type}`,
    data: {
      ...evt.data,
      raw,
      svixSignature: headers['svix-signature'],
    },
  };
}
```

To use `id` for deduplication and `ts` for explicit timestamps:

```javascript
function transform(evt, headers = {}, queryParams = {}, raw = '') {
  return {
    id: evt.data.email_id,       // Deduplicate by Resend email ID
    ts: new Date(evt.created_at).getTime(),  // Use Resend's event timestamp
    name: `resend/${evt.type}`,
    data: evt.data,
  };
}
```

**Step 3: Configure Resend**

Copy the Inngest webhook URL to Resend's webhook dashboard.

### Resend Event Types

| Event | Description |
|-------|-------------|
| `email.sent` | API request successful |
| `email.delivered` | Delivered to recipient's server |
| `email.bounced` | Permanently rejected |
| `email.delivery_delayed` | Temporary delivery failure |
| `email.complained` | Marked as spam |
| `email.opened` | Recipient opened email |
| `email.clicked` | Recipient clicked link |

### Pattern: Handle Bounced Emails

```typescript
export const handleBouncedEmail = inngest.createFunction(
  { id: "handle-bounced-email" },
  { event: "resend/email.bounced" },
  async ({ event, step }) => {
    const email = event.data.to[0];

    await step.run("invalidate-email", async () => {
      const user = await db.users.findByEmail(email);
      if (user) {
        await db.users.update({
          where: { id: user.id },
          data: { emailStatus: "invalid" },
        });
      }
    });

    await step.run("notify-team", async () => {
      await slack.send({
        channel: "#email-issues",
        text: `Email bounced: ${email}`,
      });
    });
  }
);
```

### Pattern: Drip Campaign with Engagement Tracking

```typescript
export const signupDripCampaign = inngest.createFunction(
  { id: "signup-drip-campaign" },
  { event: "app/user.signup" },
  async ({ event, step }) => {
    const userId = event.data.userId;
    const email = event.data.email;

    // Step 1: Send welcome email
    const welcomeEmail = await step.run("send-welcome-email", async () => {
      return await resend.emails.send({
        to: email,
        subject: "Welcome to Our App!",
        html: renderWelcomeEmail(event.data),
      });
    });

    // Step 2: Wait for engagement (email opened) with 3 day timeout
    const emailOpened = await step.waitForEvent("wait-for-open", {
      event: "resend/email.opened",
      timeout: "3d",
      if: `async.data.email_id == "${welcomeEmail.id}"`,
    });

    if (emailOpened) {
      // User engaged - send power user tips after 1 day
      await step.sleep("wait-before-tips", "1d");

      await step.run("send-power-tips", async () => {
        return await resend.emails.send({
          to: email,
          subject: "Pro Tips for Power Users",
          html: renderPowerTipsEmail(event.data),
        });
      });
    } else {
      // User didn't engage - check if they've upgraded before sending offer
      const user = await step.run("check-user-status", async () => {
        return await db.users.findUnique({ where: { id: userId } });
      });

      if (user.plan === "free") {
        await step.run("send-trial-offer", async () => {
          return await resend.emails.send({
            to: email,
            subject: "Special Offer Just for You",
            html: renderTrialOfferEmail(event.data),
          });
        });
      }
    }

    return { completed: true, userId };
  }
);
```

### Pattern: Send Bulk Emails with Throttling

```typescript
// Parent function to initiate bulk send
export const sendBulkEmails = inngest.createFunction(
  { id: "send-bulk-emails" },
  { event: "email/bulk.requested" },
  async ({ event, step }) => {
    const { campaignId, recipients } = event.data;

    // Fan out to individual email sends
    await step.sendEvent(
      "queue-emails",
      recipients.map((recipient) => ({
        name: "email/single.send",
        data: {
          campaignId,
          email: recipient.email,
          userId: recipient.userId,
          templateData: recipient.templateData,
        },
      }))
    );

    return { queued: recipients.length };
  }
);

// Child function with throttling to respect Resend limits
export const sendSingleEmail = inngest.createFunction(
  {
    id: "send-single-email",
    throttle: {
      limit: 10,    // Resend allows ~10/second
      period: "1s",
    },
  },
  { event: "email/single.send" },
  async ({ event, step }) => {
    const result = await step.run("send", async () => {
      return await resend.emails.send({
        to: event.data.email,
        subject: event.data.templateData.subject,
        html: renderTemplate(event.data.templateData),
      });
    });

    return result;
  }
);
```

**HogCaster's choice:** HogCaster uses the synchronous pattern (direct webhook processing) for Resend webhooks, NOT the Inngest event-driven pattern. Resend webhooks are received at `POST /api/webhooks/resend` and processed synchronously for lower latency and subscription safety. See `specs/modules/inngest-functions.md` (Webhook Event Processing section) for full rationale.

---

## 6. Webhook Endpoint Pattern for Vercel

When using Inngest with Vercel, you need to set up an API route that serves as the webhook endpoint for Inngest to communicate with your functions.

### Setting Up the Inngest API Route

Create an API route at `/api/inngest` that serves the Inngest handler:

```typescript
// app/api/inngest/route.ts (Next.js App Router)
import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { myFunction, anotherFunction } from "@/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    myFunction,
    anotherFunction,
    // Add all your Inngest functions here
  ],
});
```

For Pages Router:

```typescript
// pages/api/inngest.ts (Next.js Pages Router)
import { serve } from "inngest/next";
import { inngest } from "@/inngest/client";
import { myFunction, anotherFunction } from "@/inngest/functions";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [myFunction, anotherFunction],
});
```

### Receiving External Webhooks and Transforming to Inngest Events

When integrating external services like Resend, you can create a dedicated webhook endpoint that receives events and transforms them into Inngest events:

```typescript
// app/api/webhooks/resend/route.ts
import { NextRequest, NextResponse } from "next/server";
import { inngest } from "@/inngest/client";

// Resend webhook payload types
interface ResendWebhookPayload {
  type: string;
  created_at: string;
  data: {
    email_id: string;
    from: string;
    to: string[];
    subject: string;
    created_at: string;
    [key: string]: unknown;
  };
}

export async function POST(request: NextRequest) {
  try {
    const payload: ResendWebhookPayload = await request.json();

    // Optional: Verify webhook signature (recommended for production)
    // const signature = request.headers.get("svix-signature");
    // verifySignature(payload, signature);

    // Transform Resend webhook into Inngest event
    await inngest.send({
      name: `resend/${payload.type}`,
      data: {
        emailId: payload.data.email_id,
        from: payload.data.from,
        to: payload.data.to,
        subject: payload.data.subject,
        createdAt: payload.data.created_at,
        rawPayload: payload.data,
      },
    });

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("Webhook error:", error);
    return NextResponse.json(
      { error: "Webhook processing failed" },
      { status: 500 }
    );
  }
}
```

### Complete Resend Webhook Handler Pattern

Here's a complete pattern that handles multiple Resend event types:

```typescript
// app/api/webhooks/resend/route.ts
import { NextRequest, NextResponse } from "next/server";
import { inngest } from "@/inngest/client";
import crypto from "crypto";

interface ResendWebhookPayload {
  type:
    | "email.sent"
    | "email.delivered"
    | "email.bounced"
    | "email.complained"
    | "email.delivery_delayed"
    | "email.opened"
    | "email.clicked";
  created_at: string;
  data: {
    email_id: string;
    from: string;
    to: string[];
    subject: string;
    created_at: string;
    click?: { link: string };
    bounce?: { message: string };
  };
}

// Verify Resend webhook signature (using Svix)
//
// RECOMMENDED: Use `resend.webhooks.verify()` (from the Resend SDK) or the
// Svix library (`@svix/webhooks`) instead of manual verification.
//
// If you must verify manually, note the Svix signing protocol:
//   1. Strip the `whsec_` prefix from the signing secret
//   2. Base64-decode the remaining secret to get the HMAC key
//   3. Sign the string: `${svix_id}.${svix_timestamp}.${body}`
//   4. Compare the resulting base64 signature against the `svix-signature` header
//
function verifyWebhookSignature(
  body: string,
  headers: Headers,
  secret: string
): boolean {
  const svixId = headers.get("svix-id");
  const svixTimestamp = headers.get("svix-timestamp");
  const svixSignature = headers.get("svix-signature");
  if (!svixId || !svixTimestamp || !svixSignature) return false;

  // Strip "whsec_" prefix and base64-decode to get the raw key
  const secretBytes = Buffer.from(secret.replace("whsec_", ""), "base64");

  // Svix signs: "${svix_id}.${svix_timestamp}.${body}"
  const signedContent = `${svixId}.${svixTimestamp}.${body}`;
  const expectedSignature = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");

  // svix-signature header may contain multiple versioned sigs: "v1,<base64> v1,<base64>"
  const passedSignatures = svixSignature.split(" ").map((s) => s.split(",")[1]);
  return passedSignatures.some(
    (sig) =>
      sig &&
      crypto.timingSafeEqual(
        Buffer.from(sig),
        Buffer.from(expectedSignature)
      )
  );
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();

  // Verify signature in production
  if (process.env.NODE_ENV === "production") {
    const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;

    if (!webhookSecret) {
      console.error("RESEND_WEBHOOK_SECRET not configured");
      return NextResponse.json(
        { error: "Server configuration error" },
        { status: 500 }
      );
    }

    const isValid = verifyWebhookSignature(rawBody, request.headers, webhookSecret);
    if (!isValid) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
    }
  }

  try {
    const payload: ResendWebhookPayload = JSON.parse(rawBody);

    // Send event to Inngest with standardized naming
    await inngest.send({
      name: `resend/${payload.type}`,
      data: {
        emailId: payload.data.email_id,
        from: payload.data.from,
        to: payload.data.to,
        subject: payload.data.subject,
        createdAt: payload.data.created_at,
        // Include type-specific data
        ...(payload.data.click && { clickedLink: payload.data.click.link }),
        ...(payload.data.bounce && {
          bounceMessage: payload.data.bounce.message,
        }),
      },
    });

    return NextResponse.json({ received: true, type: payload.type });
  } catch (error) {
    console.error("Resend webhook error:", error);
    return NextResponse.json(
      { error: "Failed to process webhook" },
      { status: 500 }
    );
  }
}

// Disable body parsing since we need raw body for signature verification
export const config = {
  api: {
    bodyParser: false,
  },
};
```

### Corresponding Inngest Functions

Create Inngest functions that respond to the transformed webhook events:

```typescript
// lib/inngest/functions/resend-handlers.ts
import { inngest } from "../client";

export const handleEmailDelivered = inngest.createFunction(
  { id: "handle-email-delivered" },
  { event: "resend/email.delivered" },
  async ({ event, step }) => {
    await step.run("log-delivery", async () => {
      console.log(`Email ${event.data.emailId} delivered to ${event.data.to}`);
      // Update database, analytics, etc.
    });
  }
);

export const handleEmailBounced = inngest.createFunction(
  { id: "handle-email-bounced" },
  { event: "resend/email.bounced" },
  async ({ event, step }) => {
    const email = event.data.to[0];

    await step.run("mark-email-invalid", async () => {
      // Update user's email status in database
      await db.users.update({
        where: { email },
        data: { emailStatus: "bounced", emailBounceReason: event.data.bounceMessage },
      });
    });

    await step.run("notify-team", async () => {
      // Send Slack notification or create support ticket
    });
  }
);

export const handleEmailOpened = inngest.createFunction(
  { id: "handle-email-opened" },
  { event: "resend/email.opened" },
  async ({ event, step }) => {
    await step.run("track-engagement", async () => {
      // Track email engagement metrics
      await analytics.track("email_opened", {
        emailId: event.data.emailId,
        recipient: event.data.to[0],
      });
    });
  }
);
```

### Vercel Configuration

Ensure your Vercel project is configured to handle webhooks:

```json
// vercel.json
{
  "functions": {
    "app/api/inngest/route.ts": {
      "maxDuration": 60
    },
    "app/api/webhooks/resend/route.ts": {
      "maxDuration": 10
    }
  }
}
```

### Environment Variables

Set up the required environment variables in Vercel:

```bash
# Inngest
INNGEST_EVENT_KEY=your_event_key
INNGEST_SIGNING_KEY=your_signing_key

# Resend Webhook (optional but recommended)
RESEND_WEBHOOK_SECRET=your_webhook_secret
```

---

## 7. Step Functions for Orchestration

Steps are the fundamental building blocks for creating durable, multi-step workflows. Each step executes independently and is automatically retried on failure.

### Core Step Methods

#### step.run() - Execute Code

Run synchronous or asynchronous code with automatic retry:

```typescript
const result = await step.run("step-id", async () => {
  // Your code here
  return { data: "result" };
});
```

#### step.sleep() - Pause Execution

Pause for a duration without consuming compute:

```typescript
// String format
await step.sleep("wait-30-min", "30m");
await step.sleep("wait-2-hours", "2 hours");
await step.sleep("wait-1-day", "1d");

// Milliseconds
await step.sleep("wait-5-sec", 5000);

// Temporal.Duration (v3.33.0+)
await step.sleep("wait-temporal", Temporal.Duration.from({ hours: 1 }));
```

**Maximum sleep:** 1 year (7 days on free tier)

#### step.sleepUntil() - Pause Until Specific Time

Accepts an ISO datetime string, `Date` object, or (v3.33.0+) `Temporal.Instant` / `Temporal.ZonedDateTime`:

```typescript
// ISO datetime string
await step.sleepUntil("wait-until-midnight", "2024-12-31T00:00:00Z");

// Date object
const targetDate = new Date("2024-12-25T09:00:00");
await step.sleepUntil("wait-until-christmas", targetDate);

// Temporal types (v3.33.0+)
await step.sleepUntil("wait-temporal", Temporal.Instant.from("2024-12-31T00:00:00Z"));
```

#### step.waitForEvent() - Wait for Another Event

Pause execution until a specific event is received:

```typescript
// Wait up to 7 days for approval
const approval = await step.waitForEvent("wait-for-approval", {
  event: "app/invoice.approved",
  timeout: "7d",
  match: "data.invoiceId",  // Match on invoiceId between trigger and wait event
});

if (approval) {
  // Approval received
  await step.run("process-approval", async () => {
    return await processApproval(approval.data);
  });
} else {
  // Timeout - no approval received
  await step.run("handle-timeout", async () => {
    return await sendReminderEmail();
  });
}
```

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `event` | string | Event name to wait for |
| `timeout` | string | Max wait time (e.g., "7d", "1h") |
| `match` | string | Property to match between events (dot notation) |
| `if` | string | CEL expression for conditional matching |

**Note:** `match` and `if` are **mutually exclusive** — you cannot use both on the same `waitForEvent` call.

**Race condition warning:** Events sent _before_ the function reaches its `waitForEvent` step will not be caught. If a child function completes before the parent sets up its `waitForEvent`, the event is missed. Design patterns accordingly (e.g., use `step.sleep` before the child starts, or use database-backed coordination).

#### step.invoke() - Call Another Function

Invoke another Inngest function and wait for its result:

```typescript
import { referenceFunction } from "inngest";

// Direct invocation
const result = await step.invoke("compute-value", {
  function: computeSquare,
  data: { number: 4 },
  timeout: "5m",  // Optional timeout
});

// Using function reference (for cross-app invocation)
const result = await step.invoke("external-compute", {
  function: referenceFunction({ functionId: "external-app/compute" }),
  data: { input: "data" },
});
```

**Key properties:**
- Default timeout is 1 year
- If the invoked function fails, the calling step throws a `NonRetriableError`

#### step.sendEvent() - Trigger Other Functions

Send events to trigger other functions (fan-out pattern):

```typescript
// Single event
await step.sendEvent("trigger-processing", {
  name: "app/user.process",
  data: { userId: "123" },
});

// Multiple events (max 5,000 per request)
await step.sendEvent("trigger-batch", [
  { name: "app/email.send", data: { to: "user1@example.com" } },
  { name: "app/email.send", data: { to: "user2@example.com" } },
  { name: "app/email.send", data: { to: "user3@example.com" } },
]);
```

**Limit:** Maximum 5,000 events per `step.sendEvent()` call.

### Complete Orchestration Example

```typescript
export const orderFulfillment = inngest.createFunction(
  { id: "order-fulfillment" },
  { event: "shop/order.created" },
  async ({ event, step }) => {
    const order = event.data;

    // Step 1: Validate inventory (parallel checks)
    const checkItem1 = step.run("check-inventory-1", async () => {
      return await checkInventory(order.items[0]);
    });
    const checkItem2 = step.run("check-inventory-2", async () => {
      return await checkInventory(order.items[1]);
    });
    const [inv1, inv2] = await Promise.all([checkItem1, checkItem2]);

    if (!inv1.available || !inv2.available) {
      throw new NonRetriableError("Items out of stock");
    }

    // Step 2: Process payment
    const payment = await step.run("process-payment", async () => {
      return await stripe.charges.create({
        amount: order.total,
        currency: "usd",
        customer: order.customerId,
      });
    });

    // Step 3: Send confirmation email
    await step.run("send-confirmation", async () => {
      return await resend.emails.send({
        to: order.email,
        subject: "Order Confirmed!",
        html: renderOrderConfirmation(order, payment),
      });
    });

    // Step 4: Wait for shipping label (from warehouse system)
    const shippingLabel = await step.waitForEvent("wait-for-label", {
      event: "warehouse/label.created",
      timeout: "2d",
      match: "data.orderId",
    });

    if (!shippingLabel) {
      // Escalate if no label after 2 days
      await step.run("escalate", async () => {
        return await notifySupport(order.id, "No shipping label created");
      });
      return { status: "escalated" };
    }

    // Step 5: Send shipping notification
    await step.run("send-shipping-email", async () => {
      return await resend.emails.send({
        to: order.email,
        subject: "Your Order Has Shipped!",
        html: renderShippingEmail(order, shippingLabel.data),
      });
    });

    // Step 6: Wait 7 days then send review request
    await step.sleep("wait-for-delivery", "7d");

    await step.run("send-review-request", async () => {
      return await resend.emails.send({
        to: order.email,
        subject: "How was your order?",
        html: renderReviewRequestEmail(order),
      });
    });

    return { status: "completed", orderId: order.id };
  }
);
```

---

## 8. Bun.serve Integration Pattern

When using Inngest with Bun (instead of Next.js), you mount the Inngest serve handler directly in your `Bun.serve` fetch handler.

### Inngest Client Setup

```typescript
// src/inngest/client.ts
import { Inngest, EventSchemas } from 'inngest';

export const inngest = new Inngest({
  id: 'hogcaster',
  schemas: new EventSchemas().fromRecord<Events>(),
});
```

### Serve Handler

```typescript
// src/inngest/index.ts
import { serve } from 'inngest/bun'; // Bun-specific adapter
import { inngest } from './client';
import { sendBroadcast, sendBatch } from './functions';

export const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch],
});
```

### Mounting in Bun.serve

Mount the Inngest handler at `/api/inngest` inside the `Bun.serve` fetch function:

```typescript
// src/index.ts
import { inngestHandler } from './inngest';

Bun.serve({
  port: process.env.PORT || 3000,
  async fetch(req) {
    const url = new URL(req.url);

    // Mount Inngest at /api/inngest
    if (url.pathname.startsWith('/api/inngest')) {
      return inngestHandler(req);
    }

    // ... other routes
    return router.handle(req);
  },
});
```

### Key Differences: Next.js vs Bun

| Aspect | Next.js | Bun |
|--------|---------|-----|
| Import | `import { serve } from 'inngest/next'` | `import { serve } from 'inngest/bun'` |
| Export style | `export const { GET, POST, PUT } = serve(...)` | `const handler = serve(...)` |
| Routing | File-based (`app/api/inngest/route.ts`) | Manual in `Bun.serve` fetch handler |
| Body parsing | Handled by Next.js | Handled by Inngest Bun adapter |
| Runtime | Node.js (or Edge) | Bun |

### Local Development

Run the Inngest dev server alongside Bun:

```bash
# Terminal 1: Start Inngest dev server
npx inngest-cli@latest dev

# Terminal 2: Start Bun app
bun run src/index.ts
```

The Inngest dev server runs at `http://localhost:8288` and automatically discovers functions served at `/api/inngest`. Set `INNGEST_DEV_SERVER_URL=http://localhost:8288` in your `.env.local` if needed.

### Vercel Deployment with Bun Runtime

For production on Vercel using Bun runtime:

1. Create a Vercel-compatible entry point:

```typescript
// api/index.ts
import { inngestHandler } from '../src/inngest';
import { router } from '../src/api';

export default async function handler(req: Request) {
  const url = new URL(req.url);

  if (url.pathname.startsWith('/api/inngest')) {
    return inngestHandler(req);
  }

  return router.handle(req);
}
```

2. Configure `vercel.json` for the Bun runtime:

```json
{
  "functions": {
    "api/index.ts": {
      "runtime": "@vercel/bun",
      "maxDuration": 30
    }
  },
  "rewrites": [
    { "source": "/(.*)", "destination": "/api/index.ts" }
  ]
}
```

3. Register the serve URL in Inngest Cloud: `https://your-app.vercel.app/api/inngest`

---

## Quick Reference

### Configuration Options Summary

```typescript
inngest.createFunction(
  {
    id: "function-id",           // Required: unique identifier
    name: "Display Name",        // Optional: UI display name
    retries: 4,                  // Optional: retry attempts (0-20)
    concurrency: {               // Optional: limit concurrent runs
      limit: 10,
      key: "event.data.userId",
      scope: "fn",               // "fn" | "env" | "account"
    },
    cancelOn: [                  // Optional: cancel on event
      { event: "app/user.deleted", match: "data.userId" },
    ],
    debounce: {                  // Optional: delay until quiet
      period: "5s",
      key: "event.data.userId",
    },
    idempotency: "event.data.paymentId", // Optional: 24h dedup by key
    priority: {                  // Optional: run priority
      run: "event.data.priority == 'high' ? 100 : 0",
    },
    throttle: {                  // Optional: queue excess runs
      limit: 100,
      period: "1m",
      burst: 20,
      key: "event.data.userId",
    },
    rateLimit: {                 // Optional: discard excess runs
      limit: 1,
      period: "1h",
      key: "event.data.userId",
    },
    batchEvents: {               // Optional: batch multiple events
      maxSize: 100,
      timeout: "5s",
    },
    onFailure: async () => {},   // Optional: failure handler
  },
  { event: "app/event.name" },   // Trigger
  async ({ event, step }) => {}, // Handler
);
```

### Step Methods Summary

| Method | Purpose | Returns |
|--------|---------|---------|
| `step.run(id, fn)` | Execute retriable code | Promise with result |
| `step.sleep(id, duration)` | Pause for duration | Promise (void) |
| `step.sleepUntil(id, datetime)` | Pause until time | Promise (void) |
| `step.waitForEvent(id, opts)` | Wait for event | Promise (event or null) |
| `step.invoke(id, opts)` | Call another function | Promise with result |
| `step.sendEvent(id, events)` | Trigger functions | Promise with event IDs |

### Limits & Constraints

| Limit | Value |
|-------|-------|
| Events per `step.sendEvent()` request | 5,000 |
| Step return data | 4MB max |
| Function run state size | 32MB max |
| Individual step execution timeout | 2 hours |
| `step.invoke()` timeout | 1 year |
| Default send event payload | 512KB (adjustable) |
| Steps per function | 1,000 |
| Retries per step | 0–20 |
| Max sleep duration | 1 year (7 days on free tier) |

---

---

## 9. Event Sequencing

### Event Ordering Guarantees

Inngest does **not** guarantee ordering across different functions. However, **FIFO ordering IS guaranteed within the same function's queue** (except during retries, which may reorder). When multiple events are sent via `step.sendEvent()`, they may be processed in any order by different target functions. Specifically:

| Scenario | Ordering Guarantee |
|----------|--------------------|
| Multiple events sent in one `step.sendEvent()` | No ordering across different functions; FIFO within the same function's queue |
| Events sent from different function runs | No ordering guarantee across functions |
| Events triggering the same function | FIFO within that function's queue (except retries) |
| Steps within a single function | Ordered (sequential execution unless using `Promise.all`) |

**Implication for HogCaster:** The `send-batch` functions triggered by fan-out may execute in any order. Batch 5 could complete before batch 0. This is fine because each batch operates independently on its own set of recipients.

### Ensuring Order When Needed

If ordering is required (not needed in HogCaster v1.0), use:
- `step.waitForEvent()` to chain function executions
- `step.invoke()` to call and await another function synchronously
- Sequential `step.run()` calls within a single function

---

## 10. Parent-Child Completion Tracking

### The Problem

When a parent function fans out to N child functions via `step.sendEvent()`, the parent has no built-in way to know when all children complete. `step.sendEvent()` is fire-and-forget — it returns immediately after events are queued.

### Patterns for Completion Tracking

**Pattern 1: Atomic Counter (HogCaster's Approach)**

Each child atomically increments a counter in the database. The last child to increment detects completion:

```typescript
// In each child (send-batch) function:
const updated = await db.broadcasts.incrementBatchesCompleted(broadcastId);
if (updated.batches_completed >= updated.total_batches) {
  await db.broadcasts.update(broadcastId, { status: 'sent' });
}
```

Pros: Simple, no polling, works with any number of children.
Cons: Requires database for shared state.

**Pattern 2: `step.waitForEvent()` (Alternative)**

Parent waits for a completion event from each child:

```typescript
// Parent waits for all children to report completion
for (let i = 0; i < totalBatches; i++) {
  await step.waitForEvent(`wait-batch-${i}`, {
    event: 'broadcast/batch-complete',
    timeout: '5m',
    if: `async.data.batchIndex == ${i} && async.data.broadcastId == "${broadcastId}"`,
  });
}
```

Pros: No external state needed.
Cons: Each `waitForEvent` consumes a step; limit of 1,000 steps per function. Not suitable for large fan-outs (100+ batches).

**HogCaster uses Pattern 1** (atomic counter) because broadcasts can have many batches.

---

## 11. Bun Request Body Handling

### Raw Body Access for Webhook Signature Verification

The Inngest Bun adapter (`inngest/bun`) handles request body parsing internally. When mounting the Inngest serve handler in `Bun.serve`, no special body handling is needed:

```typescript
import { serve } from 'inngest/bun';

const inngestHandler = serve({
  client: inngest,
  functions: [sendBroadcast, sendBatch],
});

// The handler receives a standard Request object
// inngest/bun reads the raw body internally for signature verification
Bun.serve({
  fetch(req) {
    if (url.pathname.startsWith('/api/inngest')) {
      return inngestHandler(req);
    }
    // ...
  },
});
```

**Key point:** Do NOT consume `req.text()` or `req.json()` before passing the request to the Inngest handler. The adapter needs the raw body for Inngest signing key verification.

For Resend webhook signature verification (separate from Inngest), Bun's `Request.text()` returns the raw body correctly:

```typescript
// Resend webhook handler — reads raw body for HMAC verification
const rawBody = await req.text();
const isValid = verifyWebhookSignature(rawBody, headers, secret);
```

### Idempotency in Inngest

Inngest has **two built-in idempotency mechanisms**:

1. **Event-level `id` field**: Set an `id` on any event — duplicate IDs within a 24-hour window won't trigger new function executions
   ```typescript
   await inngest.send({
     id: `user-signup-${userId}`,  // Deduplication key
     name: "app/user.signup",
     data: { userId },
   });
   ```
2. **Function-level `idempotency` config**: Use a CEL expression to derive a key from event data. Effectively equivalent to `rateLimit: { key, limit: 1, period: "24h" }`:
   ```typescript
   inngest.createFunction(
     {
       id: "process-payment",
       idempotency: "event.data.paymentId",  // One execution per paymentId per 24h
     },
     { event: "payment/requested" },
     async ({ event, step }) => { /* ... */ }
   );
   ```

Additional idempotency layers used by HogCaster:

3. **`step.run()` memoization**: Each step ID is memoized — if a function is retried, completed steps are not re-executed
4. **Concurrency limits**: `concurrency: { limit: 1, key: 'event.data.broadcastId' }` prevents parallel execution of the same broadcast
5. **Application-level idempotency**: HogCaster uses `ON CONFLICT DO NOTHING` for `broadcast_sends` inserts

---

## 12. Subscription Filtering Pre-Fan-Out

### Why Filter Before Fan-Out

In HogCaster's broadcast send flow, subscription filtering happens **before** fan-out to batch sends. This is a deliberate design choice:

```
send-broadcast function:
  1. Fetch all cohort members from PostHog
  2. Filter against subscriptions table (remove unsubscribed/bounced/complained)  ← HERE
  3. Chunk remaining recipients into batches of 100
  4. Fan-out to send-batch functions
```

**Why not filter per-batch?**
- Filtering per-batch would require each `send-batch` function to independently query the subscriptions table
- The subscription check is a single query against the full recipient list, which is more efficient than N queries (one per batch)
- Filtering pre-fan-out means only subscribed recipients are included in the fan-out events, reducing event payload size and Inngest queue depth

**Trade-off:** All cohort members must be held in memory during the filter step. For very large cohorts (100K+), this could be memory-intensive within a single `step.run()` call. See the large cohort memory considerations in the PostHog research doc.

### Idempotency with Resend

When Inngest retries a `send-batch` function, the Resend batch API may have already processed some or all emails from the previous attempt. HogCaster ensures safe retries through:

1. **`Idempotency-Key` request header**: Resend's API-level deduplication header. Set to `${broadcastId}-${distinctId}` on every send request to prevent duplicate API calls from producing duplicate emails.
2. **`X-Entity-Ref-ID` email header**: Set to `${broadcastId}-${distinctId}`. This prevents **Gmail from threading** unrelated emails together — it does NOT provide API-level deduplication.
3. **`broadcast_sends` idempotency key**: `ON CONFLICT (idempotency_key) DO NOTHING` prevents duplicate database records.
4. **Inngest step memoization**: Completed steps within a function run are not re-executed on retry.

This multi-layer idempotency ensures that retries never result in duplicate emails or database records.

---

## 13. Function Cancellation with `cancelOn`

### Overview

The `cancelOn` config option cancels a running or sleeping function when a specific event is received. This is useful for stopping long-running processes when external state changes (e.g., a user is deleted, a broadcast is cancelled).

### Config API

```typescript
inngest.createFunction(
  {
    id: "my-function",
    cancelOn: [
      {
        event: "app/resource.deleted",  // Required: event that triggers cancellation
        match: "data.resourceId",       // Optional: match field between trigger and cancel events
        // OR
        if: "event.data.id == async.data.id",  // Optional: CEL expression (mutually exclusive with match)
        timeout: "1h",                  // Optional: time window for cancellation
      },
    ],
  },
  { event: "app/resource.created" },
  async ({ event, step }) => { /* ... */ }
);
```

### Parameters

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `event` | `string` | Yes | Event name that triggers cancellation |
| `match` | `string` | No | Property to match between the triggering event and cancelling event (dot notation, e.g., `data.userId`). Cannot be combined with `if`. |
| `if` | `string` | No | CEL expression for conditional matching. The triggering event is `event`, the cancelling event is `async`. Cannot be combined with `match`. |
| `timeout` | `string` | No | Time window during which the cancellation event is valid (e.g., `"30m"`, `"1h"`, `"2.5d"`). After this, the function continues even if the event arrives. |

### Key Behaviors

1. **Cancellation happens between steps.** If a `step.run()` is currently executing, it completes before the function is cancelled. Steps are atomic.
2. **`match` and `if` are mutually exclusive.** Use `match` for simple field equality; use `if` for complex multi-field or logical expressions.
3. **Multiple cancellation rules.** `cancelOn` is an array — a function can be cancelled by any of several event types.
4. **No cleanup hook.** There is no built-in callback when a function is cancelled via `cancelOn`. If cleanup is needed, use a separate function that listens for the cancellation event.

### Example: Cancel Scheduled Reminder

```typescript
const scheduleReminder = inngest.createFunction(
  {
    id: "schedule-reminder",
    cancelOn: [
      { event: "tasks/deleted", if: "event.data.id == async.data.id" },
    ],
  },
  { event: "tasks/reminder.created" },
  async ({ event, step }) => {
    await step.sleepUntil("sleep-until-remind-at", event.data.remindAt);

    await step.run("send-reminder", async () => {
      await pushNotificationService.push(event.data.userId, event.data.reminderBody);
    });
  }
);
```

If a `tasks/deleted` event with a matching `id` arrives while the function is sleeping, the function is cancelled and the reminder is never sent.

### Example: Cancel Pending Email Batches

```typescript
const sendBatch = inngest.createFunction(
  {
    id: "send-batch",
    throttle: { limit: 2, period: "1s" },
    cancelOn: [
      {
        event: "broadcast/cancelled",
        if: "event.data.broadcastId == async.data.broadcastId",
      },
    ],
  },
  { event: "broadcast/send-batch" },
  async ({ event, step }) => {
    // If broadcast/cancelled arrives while this function is queued
    // (due to throttling) or between steps, it is cancelled.
    // ... batch send logic
  }
);
```

**HogCaster's choice:** HogCaster v1.0 does not use `cancelOn` (no broadcast cancellation flow). v1.1 will add `cancelOn` to the `send-batch` function to support mid-send cancellation. See `specs/modules/inngest-functions.md` (Cancellation section) for the full design.

---

## Sources

- [Inngest Functions Documentation](https://www.inngest.com/docs/learn/inngest-functions)
- [Create Function Reference](https://www.inngest.com/docs/reference/functions/create)
- [Events & Triggers](https://www.inngest.com/docs/features/events-triggers)
- [Fan-out Guide](https://www.inngest.com/docs/guides/fan-out-jobs)
- [Step Parallelism](https://www.inngest.com/docs/guides/step-parallelism)
- [Errors & Retries](https://www.inngest.com/docs/guides/error-handling)
- [Retries Documentation](https://www.inngest.com/docs/features/inngest-functions/error-retries/retries)
- [Rate Limiting](https://www.inngest.com/docs/guides/rate-limiting)
- [Throttling](https://www.inngest.com/docs/guides/throttling)
- [Resend Webhook Integration](https://www.inngest.com/docs/guides/resend-webhook-events)
- [Email Sequence Example](https://www.inngest.com/docs/examples/email-sequence)
- [Inngest Steps](https://www.inngest.com/docs/learn/inngest-steps)
- [step.run() Reference](https://www.inngest.com/docs/reference/functions/step-run)
- [step.sleep() Reference](https://www.inngest.com/docs/reference/functions/step-sleep)
- [step.waitForEvent() Reference](https://www.inngest.com/docs/reference/functions/step-wait-for-event)
- [step.invoke() Reference](https://www.inngest.com/docs/reference/functions/step-invoke)
- [step.sendEvent() Reference](https://www.inngest.com/docs/reference/functions/step-send-event)
- [Cancellation (cancelOn)](https://www.inngest.com/docs/features/inngest-functions/cancellation)

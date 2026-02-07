# Resend API Research Document

This document provides comprehensive research on the Resend email API for implementation purposes.

## Table of Contents

1. [Send Email API](#send-email-api)
2. [Webhook Event Types and Payloads](#webhook-event-types-and-payloads)
3. [Webhook Signature Verification](#webhook-signature-verification)
4. [Rate Limits](#rate-limits)
5. [Batch API Limits](#batch-api-limits)
6. [Best Practices for Deliverability](#best-practices-for-deliverability)

---

## Send Email API

### Single Email Endpoint

**Endpoint:** `POST https://api.resend.com/emails`

### Required Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `from` | string | Sender email address. Supports format: `"Your Name <sender@domain.com>"` |
| `to` | string \| string[] | Recipient address(es). **Maximum 50 recipients** |
| `subject` | string | Email subject line |

### Optional Parameters

| Parameter | Type | Description |
|-----------|------|-------------|
| `html` | string | HTML version of the message |
| `text` | string | Plain text version (auto-generated from HTML if omitted) |
| `react` | React.ReactNode | React component for message (Node.js SDK only) |
| `cc` | string \| string[] | Carbon copy recipients |
| `bcc` | string \| string[] | Blind carbon copy recipients |
| `reply_to` | string \| string[] | Reply-to address(es) |
| `headers` | object | Custom email headers |
| `attachments` | array | File attachments (**40MB total limit per email**) |

**Attachment object fields:**

| Field | Type | Description |
|-------|------|-------------|
| `content` | string | Base64-encoded file content |
| `filename` | string | Name of the attached file |
| `path` | string | URL to fetch attachment from (alternative to `content`) |
| `content_type` | string | MIME type of the attachment |
| `content_id` | string | Content ID for inline images (reference via `cid:` in HTML) |

| `tags` | array | Key/value custom metadata. ASCII letters, numbers, underscores, hyphens only; max 256 characters each for name and value. |
| `scheduled_at` | string | Schedule delivery (natural language or ISO 8601) |
| `topic_id` | string | Topic subscription control for contacts |
| `template` | object | Template object with `id` (string, template ID or alias) and `variables` (object, key/value pairs). Only **published** templates can be used. |

### Code Example (Node.js)

```javascript
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

const { data, error } = await resend.emails.send({
  from: 'Acme <sender@yourdomain.com>',
  to: ['recipient@example.com'],
  subject: 'Hello World',
  html: '<p>Welcome to our service!</p>',
  reply_to: 'support@yourdomain.com',
  tags: [
    { name: 'category', value: 'welcome_email' }
  ]
});

if (error) {
  console.error('Failed to send email:', error);
} else {
  console.log('Email sent with ID:', data.id);
}
```

### Idempotency

Prevent duplicate emails by including an `Idempotency-Key` header:

```javascript
const { data, error } = await resend.emails.send({
  from: 'Acme <sender@yourdomain.com>',
  to: ['recipient@example.com'],
  subject: 'Order Confirmation',
  html: '<p>Your order has been confirmed.</p>',
}, {
  headers: {
    'Idempotency-Key': 'order-123-confirmation'
  }
});
```

- Maximum 256 characters
- Expires after 24 hours

### Template Usage

When using templates, you cannot include `html`, `text`, or `react` in the payload. The template is specified as an object:

```javascript
const { data, error } = await resend.emails.send({
  from: 'Acme <sender@yourdomain.com>',
  to: ['recipient@example.com'],
  subject: 'Welcome!',
  template: {
    id: 'your-template-id',
    variables: { name: 'John', company: 'Acme' }
  }
});
```

**Template variable constraints:**
- Key names: max 50 characters
- Reserved variable names: `FIRST_NAME`, `LAST_NAME`, `EMAIL`, `UNSUBSCRIBE_URL`
- String values: max 2,000 characters

**Template precedence:** Payload `from`, `subject`, and `reply_to` override template defaults.

---

## Webhook Event Types and Payloads

### Email Events

| Event | Description |
|-------|-------------|
| `email.sent` | API request successful, Resend will attempt delivery |
| `email.delivered` | Email successfully delivered to recipient's mail server |
| `email.bounced` | Recipient's mail server permanently rejected the email (hard bounce) |
| `email.delivery_delayed` | Temporary delivery issue (soft bounce), may resolve automatically |
| `email.complained` | Recipient marked the email as spam |
| `email.opened` | Recipient opened the email (requires tracking enabled) |
| `email.clicked` | Recipient clicked a link in the email (requires tracking enabled) |
| `email.failed` | Email failed to send due to error (invalid recipient, quota, etc.) |
| `email.received` | Inbound email received (requires inbound email setup) |

### Contact Events

| Event | Description |
|-------|-------------|
| `contact.created` | Contact successfully created (not triggered for CSV imports). (Note: CSV import behavior not documented; verify empirically.) |
| `contact.updated` | Contact was updated |
| `contact.deleted` | Contact was deleted |

### Domain Events

| Event | Description |
|-------|-------------|
| `domain.created` | Domain was added |
| `domain.updated` | Domain configuration changed |
| `domain.deleted` | Domain was removed |

### Payload Structure

All webhook payloads follow this structure:

```json
{
  "type": "email.delivered",
  "created_at": "2024-01-15T12:00:00.000Z",
  "data": {
    "email_id": "ae2014de-c168-4c61-8267-70d2662a1ce1",
    "from": "Acme <noreply@acme.com>",
    "to": ["delivered@resend.dev"],
    "subject": "Welcome to Acme"
  }
}
```

### email.sent Payload

```json
{
  "type": "email.sent",
  "created_at": "2023-02-22T23:41:12.126Z",
  "data": {
    "created_at": "2023-02-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["delivered@resend.dev"],
    "subject": "Sending this example"
  }
}
```

### email.delivered Payload

```json
{
  "type": "email.delivered",
  "created_at": "2024-02-22T23:41:12.126Z",
  "data": {
    "broadcast_id": "8b146471-e88e-4322-86af-016cd36fd216",
    "created_at": "2024-02-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["delivered@resend.dev"],
    "subject": "Sending this example",
    "template_id": "43f68331-0622-4e15-8202-246a0388854b",
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### email.bounced Payload

Includes additional bounce information:

```json
{
  "type": "email.bounced",
  "created_at": "2024-11-22T23:41:12.126Z",
  "data": {
    "broadcast_id": "8b146471-e88e-4322-86af-016cd36fd216",
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["bounced@example.com"],
    "subject": "Sending this example",
    "template_id": "43f68331-0622-4e15-8202-246a0388854b",
    "bounce": {
      "message": "The recipient's email address is on the suppression list...",
      "subType": "Suppressed",
      "type": "Permanent"
    },
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

**Bounce subtypes:**
- **Hard bounces** (`type: "Permanent"`): General, NoEmail, Suppressed
- **Soft bounces** (`type: "Transient"`, triggers `email.delivery_delayed`): General, MailboxFull, MessageTooLarge, ContentRejected, AttachmentRejected

### email.complained Payload

```json
{
  "type": "email.complained",
  "created_at": "2024-11-22T23:55:00.000Z",
  "data": {
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["complained@example.com"],
    "subject": "Sending this example",
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### email.opened Payload

```json
{
  "type": "email.opened",
  "created_at": "2024-11-22T23:50:00.000Z",
  "data": {
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["delivered@resend.dev"],
    "subject": "Sending this example",
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### email.clicked Payload

```json
{
  "type": "email.clicked",
  "created_at": "2024-11-22T23:52:00.000Z",
  "data": {
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["delivered@resend.dev"],
    "subject": "Sending this example",
    "click": {
      "link": "https://example.com/article",
      "ipAddress": "203.0.113.1",
      "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      "timestamp": "2023-02-24T05:00:57.163Z"
    },
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### email.delivery_delayed Payload

```json
{
  "type": "email.delivery_delayed",
  "created_at": "2024-11-22T23:45:00.000Z",
  "data": {
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["delayed@example.com"],
    "subject": "Sending this example",
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### email.failed Payload

```json
{
  "type": "email.failed",
  "created_at": "2024-11-22T23:42:00.000Z",
  "data": {
    "created_at": "2024-11-22T23:41:11.894719+00:00",
    "email_id": "56761188-7520-42d8-8898-ff6fc54ce618",
    "from": "Acme <onboarding@resend.dev>",
    "to": ["invalid@example.com"],
    "subject": "Sending this example",
    "failed": {
      "reason": "reached_daily_quota"
    },
    "tags": {
      "category": "confirm_email"
    }
  }
}
```

### Batch Send → Webhook Correlation

When using the batch API (`POST /emails/batch`), the response returns an array of `{ id }` objects — one per email in the batch. Each `id` is the `email_id` that will appear in subsequent webhook payloads for that email.

```javascript
// Batch send response
const { data } = await resend.batch.send([
  { from: '...', to: ['user1@example.com'], subject: '...', html: '...' },
  { from: '...', to: ['user2@example.com'], subject: '...', html: '...' },
]);
// data = [
//   { id: "ae2014de-c168-4c61-8267-70d2662a1ce1" },  // user1's email_id
//   { id: "bf3125ef-d279-5d72-9378-81e3773b2df2" },  // user2's email_id
// ]

// Later, webhooks arrive with these email_ids:
// { "type": "email.delivered", "data": { "email_id": "ae2014de-..." } }
// { "type": "email.delivered", "data": { "email_id": "bf3125ef-..." } }
```

Store the `email_id` from the batch response alongside the recipient in `broadcast_sends.resend_email_id` to correlate incoming webhooks back to specific recipients.

### Bun-Specific Webhook Implementation

Bun provides native crypto support for webhook signature verification:

```typescript
// Bun natively supports Web Crypto and Node.js crypto module
import { createHmac, timingSafeEqual } from 'crypto';

// Works identically to Node.js — no polyfills needed
function verifyWebhookSignature(
  payload: string,
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  secret: string
): boolean {
  const signedContent = `${svixId}.${svixTimestamp}.${payload}`;
  const secretBytes = Buffer.from(secret.split('_')[1], 'base64');

  const expected = createHmac('sha256', secretBytes)
    .update(signedContent)
    .digest('base64');

  const signatures = svixSignature.split(' ').map(s => s.split(',')[1]);

  return signatures.some(sig =>
    timingSafeEqual(Buffer.from(expected), Buffer.from(sig))
  );
}
```

**Bun notes:**
- Bun's `createHmac` and `timingSafeEqual` are native implementations (rewritten from polyfill in Bun v1.1.32), so HMAC-SHA256 is fast
- `Buffer.from()` with base64 encoding has minor compatibility gaps in older Bun versions; test with your Bun version
- Manual verification avoids the `svix` dependency (this applies to any runtime, not just Bun)
- Bun's `Request.text()` returns the raw body correctly for signature verification

### Important Notes

- Each webhook event is connected to a **single recipient**
- The `to` field is returned as an array for backwards compatibility but contains only one recipient per event
- Webhooks are sent as HTTP POST requests to your configured endpoint

---

## Webhook Signature Verification

### Why Verify Webhooks?

Webhooks are vulnerable to spoofing attacks. Attackers can send fake HTTP POST requests pretending to be Resend. Always verify webhook signatures to ensure authenticity.

### Verification Headers

Each webhook includes three headers for verification:

| Header | Description |
|--------|-------------|
| `svix-id` | Unique message identifier (same for retries) |
| `svix-timestamp` | Timestamp in seconds since epoch |
| `svix-signature` | Base64 encoded signatures (space delimited) |

### Method 1: Using Resend SDK (Recommended)

```javascript
import { Resend } from 'resend';
import { NextRequest, NextResponse } from 'next/server';

const resend = new Resend(process.env.RESEND_API_KEY);

export async function POST(req: NextRequest) {
  try {
    const payload = await req.text();

    const result = resend.webhooks.verify({
      payload,
      headers: {
        id: req.headers.get('svix-id'),
        timestamp: req.headers.get('svix-timestamp'),
        signature: req.headers.get('svix-signature'),
      },
      webhookSecret: process.env.RESEND_WEBHOOK_SECRET,
    });

    // Process the verified webhook
    console.log('Verified webhook:', result);

    return new NextResponse('OK', { status: 200 });
  } catch (error) {
    console.error('Webhook verification failed:', error);
    return new NextResponse('Invalid webhook', { status: 400 });
  }
}
```

### Method 2: Using Svix Library

```javascript
import { Webhook } from 'svix';

const secret = process.env.RESEND_WEBHOOK_SECRET;

export async function handleWebhook(req) {
  const payload = await req.text();

  const headers = {
    'svix-id': req.headers.get('svix-id'),
    'svix-timestamp': req.headers.get('svix-timestamp'),
    'svix-signature': req.headers.get('svix-signature'),
  };

  const wh = new Webhook(secret);

  try {
    // Throws on error, returns verified content on success
    const event = wh.verify(payload, headers);
    return event;
  } catch (err) {
    console.error('Verification failed:', err);
    throw new Error('Invalid webhook signature');
  }
}
```

### Method 3: Manual Verification

For cases where you cannot use the SDK:

```javascript
import crypto from 'crypto';

function verifyWebhook(payload, headers, secret) {
  const svixId = headers['svix-id'];
  const svixTimestamp = headers['svix-timestamp'];
  const svixSignature = headers['svix-signature'];

  // 1. Construct the signed content
  const signedContent = `${svixId}.${svixTimestamp}.${payload}`;

  // 2. Extract the secret (remove 'whsec_' prefix)
  const secretBytes = Buffer.from(secret.split('_')[1], 'base64');

  // 3. Calculate expected signature using HMAC-SHA256
  const expectedSignature = crypto
    .createHmac('sha256', secretBytes)
    .update(signedContent)
    .digest('base64');

  // 4. Parse signatures from header (may have multiple, prefixed with 'v1,')
  const signatures = svixSignature.split(' ').map(sig => {
    const [version, signature] = sig.split(',');
    return signature;
  });

  // 5. Verify using constant-time comparison
  const isValid = signatures.some(sig =>
    crypto.timingSafeEqual(
      Buffer.from(expectedSignature),
      Buffer.from(sig)
    )
  );

  // 6. Validate timestamp (prevent replay attacks)
  const timestamp = parseInt(svixTimestamp, 10);
  const now = Math.floor(Date.now() / 1000);
  const tolerance = 300; // 5 minutes

  if (Math.abs(now - timestamp) > tolerance) {
    throw new Error('Webhook timestamp too old');
  }

  if (!isValid) {
    throw new Error('Invalid webhook signature');
  }

  return JSON.parse(payload);
}
```

### Critical Implementation Notes

1. **Use raw request body**: The signature is sensitive to any changes. Do not parse JSON and re-stringify.
2. **Constant-time comparison**: Use `crypto.timingSafeEqual()` to prevent timing attacks.
3. **Timestamp validation**: Reject webhooks older than 5 minutes to prevent replay attacks.
4. **Secret format**: The webhook secret starts with `whsec_` - use only the part after the prefix for HMAC.

---

## Rate Limits

### Default Rate Limit

- **2 requests per second per team** across all API keys (default for all customers)
- Can request increase by contacting Resend support

### Rate Limit Response Headers

| Header | Description |
|--------|-------------|
| `ratelimit-limit` | Maximum requests allowed in current window |
| `ratelimit-remaining` | Requests remaining in current window |
| `ratelimit-reset` | Seconds until limit resets |
| `retry-after` | Seconds to wait before retrying (when rate limited) |

### Quota Limits

#### Email Quotas

| Header | Description |
|--------|-------------|
| `x-resend-daily-quota` | Used daily quota (free plan only) |
| `x-resend-monthly-quota` | Used monthly quota |

Both sent and received emails count toward quotas.

### Error Responses

When limits are exceeded, the API returns `429 Too Many Requests`:

```json
{
  "statusCode": 429,
  "message": "Rate limit exceeded",
  "name": "rate_limit_exceeded"
}
```

Quota errors:

| Error Type | Description |
|------------|-------------|
| `daily_quota_exceeded` | Daily limit reached (free plan). Wait 24 hours or upgrade. |
| `monthly_quota_exceeded` | Monthly limit reached. Upgrade plan to increase quota. |

### Handling Rate Limits

```javascript
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

async function sendWithRetry(emailData, maxRetries = 3) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const { data, error } = await resend.emails.send(emailData);

    if (!error) {
      return data;
    }

    if (error.statusCode === 429) {
      // Exponential backoff
      const delay = Math.pow(2, attempt) * 1000;
      console.log(`Rate limited, retrying in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
      continue;
    }

    throw error;
  }

  throw new Error('Max retries exceeded');
}
```

### Best Practices for Rate Limits

1. **Use a queue**: Implement a message queue (e.g., Redis, SQS) to buffer email requests
2. **Exponential backoff**: Increase delay between retries progressively
3. **Circuit breaker**: Fail fast on repeated rate limit errors
4. **Use batch API**: Send up to 100 emails in a single request

---

## Batch API Limits

### Endpoint

`POST https://api.resend.com/emails/batch`

### Limits

| Limit | Value |
|-------|-------|
| Maximum emails per batch | **100** |
| Maximum recipients per email | **50** (same as single email API) |
| Rate limit | **2 requests per second** (shared team-wide budget, same limit as all endpoints) |

The 100-email limit can be increased by contacting Resend support for specific needs.

### Current Constraints

**Not yet supported in batch API:**
- `attachments` field
- `scheduled_at` field

### Validation Modes

| Mode | Behavior |
|------|----------|
| `strict` (default) | Entire batch fails if any email is invalid |
| `permissive` | Valid emails are queued; invalid emails returned in errors array |

**Activating permissive mode:**
- HTTP header: `x-batch-validation: permissive`
- Node.js SDK: pass `{ validationMode: 'permissive' }` as second argument

### Code Example

```javascript
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

const { data, error } = await resend.batch.send([
  {
    from: 'Acme <sender@yourdomain.com>',
    to: ['user1@example.com'],
    subject: 'Welcome User 1',
    html: '<p>Welcome to our service!</p>',
  },
  {
    from: 'Acme <sender@yourdomain.com>',
    to: ['user2@example.com'],
    subject: 'Welcome User 2',
    html: '<p>Welcome to our service!</p>',
  },
  // ... up to 100 emails
]);

if (error) {
  console.error('Batch send failed:', error);
} else {
  console.log('Batch sent:', data);
  // data is an array of { id: string } objects
}
```

### Permissive Mode Example

```javascript
const { data, error } = await resend.batch.send(
  emails,
  { validationMode: 'permissive' }
);

// With permissive mode, check for partial failures
if (data) {
  console.log('Successfully queued:', data.length, 'emails');
}

if (error?.errors) {
  // Each error includes `index` (position in input array) and `message`
  // e.g. { "index": 2, "message": "The 'to' field is missing." }
  console.log('Failed emails:', error.errors);
}
```

### Batch API Advantages

- Reduces API calls (100 emails = 1 request vs 100 requests)
- Helps avoid rate limiting for bulk sends
- Eliminates need for custom queueing systems for moderate volumes

---

## Best Practices for Deliverability

### 1. Email Authentication (DNS Records)

Configure these DNS records for your sending domain:

#### SPF (Sender Policy Framework)

Declares which servers can send email for your domain:

```
v=spf1 include:amazonses.com ~all
```

**Important:** Only one SPF record per domain. SPF has a limit of 10 DNS lookups. Resend uses Amazon SES infrastructure. The exact SPF record is provided during domain setup via the Resend dashboard or Create Domain API.

#### MX Record

Required on the sending subdomain for bounce/complaint feedback:

```
Priority 10: feedback-smtp.us-east-1.amazonses.com (region-dependent)
```

#### DKIM (DomainKeys Identified Mail)

Resend generates 3 CNAME records pointing to `*.dkim.amazonses.com`. Add all three during domain setup to cryptographically sign your emails.

#### DMARC (Domain-based Message Authentication)

```
v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc-reports@yourdomain.com
```

**Rollout strategy:**
1. Start with `p=none` (monitoring only)
2. Move to `p=quarantine` after reviewing reports
3. Finally set `p=reject` once confident

#### Region Configuration

Resend supports multiple sending regions: `us-east-1`, `eu-west-1`, `sa-east-1`, `ap-northeast-1`. Region selection affects DNS record values (MX hostname, DKIM CNAMEs).

#### Custom Return Path

Customizable return-path subdomain (default `send`), max 63 characters, alphanumeric + hyphens, must start with a letter.

### 2. Use a Subdomain for Sending

Send from a subdomain (e.g., `mail.yourdomain.com` or `updates.yourdomain.com`):

- Isolates sending reputation from your main domain
- Protects your primary domain if issues arise
- Allows different subdomains for different email types

### 3. Maintain Low Bounce Rates

**Target:** Keep bounce rate below **4%**

```javascript
// Example: Handle bounces from webhooks
async function handleBounce(event) {
  if (event.type === 'email.bounced') {
    const email = event.data.to[0];
    const bounceType = event.data.bounce?.type;

    if (bounceType === 'Permanent') {
      // Remove from mailing list immediately
      await removeFromMailingList(email);
    }
  }
}
```

### 4. Monitor Spam Complaints

**Target:** Keep spam complaint rate below **0.08%**

```javascript
// Example: Handle complaints from webhooks
async function handleComplaint(event) {
  if (event.type === 'email.complained') {
    const email = event.data.to[0];

    // Immediately unsubscribe
    await unsubscribeContact(email);

    // Log for analysis
    await logComplaint(event);
  }
}
```

### 5. Gradual Volume Increase (Warming)

Resend's recommended warming schedule for new domains:

- Day 1: 150 emails/day
- Day 2: 250/day
- Day 3: 400/day
- Day 4: 700/day (50/hour max)
- Continue scaling ~1.4x daily for new domains
- Initial ramp-up: ~7 days; full warming: up to 42 days for high volume
- Avoid sudden spikes in sending volume

### 6. Content Best Practices

- **Clear sender name**: Use recognizable "From" name
- **Relevant subject lines**: Match subject to content
- **Include unsubscribe link**: Required by CAN-SPAM Act
- **Valid contact information**: Include physical address
- **Consistent URLs**: All links should match your domain
- **Gmail clipping**: Keep total email size under 102KB — Gmail clips messages exceeding this limit
- **Tracking and transactional emails**: Avoid link/open tracking for transactional emails (magic links, password resets, notifications) — tracking rewrites URLs and adds tracking pixels, which can harm deliverability

### 7. List Hygiene

- Remove inactive subscribers regularly
- Implement double opt-in for new subscribers
- Process bounces and complaints immediately
- Never purchase email lists

### 8. BIMI (Brand Indicators for Message Identification)

BIMI allows your brand logo to display in recipient inboxes. Requires DMARC at `p=quarantine` or `p=reject` plus a Verified Mark Certificate (VMC).

### 9. Monitoring Tools

Use these tools to monitor your sender reputation:

| Tool | Purpose |
|------|---------|
| [Google Postmaster Tools](https://postmaster.google.com/) | Gmail reputation insights |
| [Yahoo Sender Hub](https://senders.yahooinc.com/) | Yahoo complaint tracking |
| [Spamhaus](https://www.spamhaus.org/) | Blacklist checking |
| [Google Safe Browsing](https://safebrowsing.google.com/) | URL verification |

### 10. Handle Delivery Delays

Soft bounces (`email.delivery_delayed`) may resolve automatically:

```javascript
async function handleDeliveryDelayed(event) {
  if (event.type === 'email.delivery_delayed') {
    // Log but don't remove from list immediately
    // Resend will retry automatically
    await logDeliveryDelay(event);

    // Track repeated delays for the same address
    const delayCount = await getDelayCount(event.data.to[0]);
    if (delayCount > 5) {
      // Consider removing after multiple delays
      await flagForReview(event.data.to[0]);
    }
  }
}
```

### 11. Complete Webhook Handler Example

```javascript
import { Resend } from 'resend';

const resend = new Resend(process.env.RESEND_API_KEY);

export async function POST(req) {
  // Verify webhook signature
  const payload = await req.text();

  try {
    const event = resend.webhooks.verify({
      payload,
      headers: {
        id: req.headers.get('svix-id'),
        timestamp: req.headers.get('svix-timestamp'),
        signature: req.headers.get('svix-signature'),
      },
      webhookSecret: process.env.RESEND_WEBHOOK_SECRET,
    });

    // Handle different event types
    switch (event.type) {
      case 'email.delivered':
        await logDelivery(event);
        break;

      case 'email.bounced':
        await handleBounce(event);
        break;

      case 'email.complained':
        await handleComplaint(event);
        break;

      case 'email.failed':
        await handleFailure(event);
        break;

      case 'email.opened':
        await trackOpen(event);
        break;

      case 'email.clicked':
        await trackClick(event);
        break;
    }

    return new Response('OK', { status: 200 });
  } catch (error) {
    console.error('Webhook error:', error);
    return new Response('Error', { status: 400 });
  }
}
```

---

## Batch API Correlation

### Response Order

The batch API (`POST /emails/batch`) returns an array of `{ id }` objects that **matches the input order**. The first element in the response corresponds to the first email in the request, and so on. (Note: strongly implied by the `index` field in permissive error responses, but not explicitly guaranteed in docs.)

```javascript
// Request: 3 emails in order
const { data } = await resend.batch.send([
  { to: ['alice@example.com'], ... },  // index 0
  { to: ['bob@example.com'], ... },    // index 1
  { to: ['carol@example.com'], ... },  // index 2
]);
// Response: data[0].id = alice's email_id, data[1].id = bob's, data[2].id = carol's
```

### Partial Failure Behavior

With the default `strict` validation mode:
- If **any** email in the batch has a validation error, the **entire batch fails** (exact HTTP status code may be 400 or 422)
- No emails are sent; safe to fix the invalid email and retry the entire batch

With `permissive` validation mode:
- Valid emails are queued; invalid emails are returned in an `errors` array
- The response includes both `data` (successful sends) and `error.errors` (failures)
- **Caution:** Index correlation may not hold with permissive mode — use `email_id` matching instead

**HogCaster uses `strict` mode** (the default) for simplicity. If a batch fails due to validation, the Inngest function retries the batch after filtering out invalid recipients.

---

## Webhook Reliability

### Delivery Guarantees

Resend uses [Svix](https://svix.com) for webhook delivery, which provides **at-least-once** delivery:

| Property | Value |
|----------|-------|
| Delivery guarantee | At-least-once |
| Retry attempts | Up to 6 retries |
| Retry timing | Exponential backoff: ~5s, ~5m, ~30m, ~2h, ~5h, ~10h |
| Total delivery window | ~18 hours |
| Success criteria | Any 2xx response |
| Failure behavior | Retries on non-2xx, timeout, or connection failure |
| Idempotency header | `svix-id` (same value on retries of the same event) |
| Response timeout | 15 seconds — endpoint must respond within 15s or attempt is treated as failure |
| Auto-disable | Endpoints disabled after 5 consecutive days of failures |

**Note:** Webhook events can be manually replayed from the Resend dashboard.

### Deduplication Requirement

Because delivery is at-least-once, the receiving endpoint **must** deduplicate using the `svix-id` header. The same logical event will have the same `svix-id` across all retry attempts.

### Webhook Event Ordering

Resend does **not** guarantee event ordering. Events may arrive out of order:
- `email.opened` could arrive before `email.delivered`
- `email.clicked` could arrive before `email.opened`

The webhook processor must handle this gracefully (see [Module Wiring Spec](../specs/integration/module-wiring.md#out-of-order-event-handling)).

---

## Webhook Management API

### Programmatic Webhook Registration

Resend provides a Webhook Management API that allows programmatic creation, listing, and deletion of webhook endpoints:

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST /webhooks` | Create a new webhook endpoint | Requires `endpoint` and `events[]` |
| `GET /webhooks` | List all webhook endpoints | Returns array of endpoints |
| `GET /webhooks/:id` | Get a specific webhook | Returns endpoint details + signing secret |
| `PATCH /webhooks/:id` | Update a webhook endpoint | Optional: `endpoint`, `events`, `status` (enabled/disabled) |
| `DELETE /webhooks/:id` | Delete a webhook endpoint | Removes the endpoint |

### Create Webhook Request

```javascript
const { data } = await resend.webhooks.create({
  endpoint: 'https://hogcaster.app/api/webhooks/resend',
  events: [
    'email.sent',
    'email.delivered',
    'email.opened',
    'email.clicked',
    'email.bounced',
    'email.complained',
    'email.delivery_delayed',
  ],
});
// data = { id: 'wh_...', endpoint: '...', events: [...], signing_secret: 'whsec_...' }
```

**Note:** `GET /webhooks` supports pagination: `limit` (default 20, max 100), `after`, `before` cursors.

### HogCaster Setup Flow

During Resend connection setup, HogCaster **can** programmatically register its webhook endpoint via the API. The flow:

1. Admin enters Resend API key in `/setup`
2. HogCaster validates the key (`GET /domains`)
3. HogCaster calls `POST /webhooks` to register `${APP_URL}/api/webhooks/resend`
4. The response includes the `signing_secret` — store it as `RESEND_WEBHOOK_SECRET`

**Alternative (v1.0):** For simplicity, v1.0 requires the admin to manually register the webhook URL in the Resend dashboard and paste the signing secret into the deployment environment. Programmatic registration can be added in v1.1.

---

## Broadcast Correlation via Tags

### Tag Propagation to Webhooks

The Resend `tags` field on sent emails **propagates to all subsequent webhook payloads** for that email. Tags are returned as a `Record<string, string>` (object format) in webhook payloads.

### Format

**Send request** (array format):
```javascript
tags: [
  { name: 'broadcast_id', value: 'bc_789' },
  { name: 'distinct_id', value: 'user_456' },
  { name: 'cohort_id', value: 'cohort_abc' },
]
```

**Webhook payload** (object format):
```json
{
  "type": "email.delivered",
  "data": {
    "email_id": "ae2014de-...",
    "tags": {
      "broadcast_id": "bc_789",
      "distinct_id": "user_456",
      "cohort_id": "cohort_abc"
    }
  }
}
```

**Key observation:** Resend transforms the array `[{ name, value }]` send format into an object `{ name: value }` format in webhook payloads. The event forwarder must consume the object format. (Note: This array-to-object transformation is observed in practice and third-party integration examples (e.g., Inngest), though not explicitly documented in Resend's primary API docs.)

### Tag Limits

| Constraint | Value |
|------------|-------|
| Max tags per email | Not explicitly documented; practically unlimited for reasonable use |
| Max tag name length | 256 characters. Allowed: ASCII letters (a-z, A-Z), numbers (0-9), underscores (_), hyphens (-) |
| Max tag value length | 256 characters. Allowed: ASCII letters (a-z, A-Z), numbers (0-9), underscores (_), hyphens (-) |

---

## References

- [Resend Send Email API](https://resend.com/docs/api-reference/emails/send-email)
- [Resend Batch Email API](https://resend.com/docs/api-reference/emails/send-batch-emails)
- [Resend Webhook Event Types](https://resend.com/docs/dashboard/webhooks/event-types)
- [Resend Webhook Verification](https://resend.com/docs/dashboard/webhooks/verify-webhooks-requests)
- [Resend Rate Limits](https://resend.com/docs/api-reference/rate-limit)
- [Svix Manual Verification](https://docs.svix.com/receiving/verifying-payloads/how-manual)
- [Email Authentication Guide](https://resend.com/blog/email-authentication-a-developers-guide)
- [Why Emails Go to Spam](https://resend.com/blog/why-your-emails-are-going-to-spam)
- [Create Domain API](https://resend.com/docs/api-reference/domains/create-domain)
- [Update Webhook API](https://resend.com/docs/api-reference/webhooks/update-webhook)
- [Warming Up Guide](https://resend.com/docs/knowledge-base/warming-up)
- [Resend Deliverability Tips](https://resend.com/blog/top-10-email-deliverability-tips)
- [Batch Validation Modes Changelog](https://resend.com/changelog/batch-validation-modes)

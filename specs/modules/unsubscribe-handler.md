# Unsubscribe Handler Spec

## Overview

The unsubscribe handler module manages the user-facing unsubscribe flow. It provides public endpoints (no authentication required) that allow email recipients to opt out of future broadcasts. The handler:
- Renders an unsubscribe confirmation page
- Processes unsubscription requests
- Updates subscription status in the database
- Fires tracking events to PostHog

**Single-tenant:** No org lookup needed. The unsubscribe flow operates directly on the single instance's data.

## Public Interface

### Types

```typescript
export interface UnsubscribeRequest {
  sendId: string; // broadcast_send.id from unsubscribe link
}

export interface UnsubscribeResult {
  success: boolean;
  subscription: {
    email: string;
    status: 'unsubscribed';
    unsubscribedAt: Date;
  };
  broadcast: {
    id: string;
    name: string;
  };
}

export interface UnsubscribeContext {
  sendId: string;
  broadcastSend: {
    id: string;
    email: string;
    posthogDistinctId: string;
    broadcastId: string;
  };
  broadcast: {
    id: string;
    name: string;
  };
  subscription: {
    id: string;
    status: string;
  } | null;
}
```

### Error Types

```typescript
export type UnsubscribeErrorCode =
  | 'SEND_NOT_FOUND'       // Invalid or expired sendId
  | 'ALREADY_UNSUBSCRIBED' // User already unsubscribed (soft error)
  | 'DATABASE_ERROR';      // Storage failure

export interface UnsubscribeError {
  code: UnsubscribeErrorCode;
  message: string;
}
```

### Handler Interface

```typescript
export interface UnsubscribeHandler {
  getUnsubscribePage(
    sendId: string
  ): Promise<Result<UnsubscribeContext, UnsubscribeError>>;

  processUnsubscribe(
    sendId: string
  ): Promise<Result<UnsubscribeResult, UnsubscribeError>>;
}
```

### Factory Function

```typescript
export interface UnsubscribeHandlerDeps {
  db: Database;
  posthog: PostHogClient;
}

export function createUnsubscribeHandler(
  deps: UnsubscribeHandlerDeps
): UnsubscribeHandler;
```

## API Endpoints

### GET /unsubscribe/{sendId}

Renders the unsubscribe confirmation page.

**Response:**
- `200 OK`: HTML page with unsubscribe confirmation form
- `404 Not Found`: Invalid or expired sendId
- `410 Gone`: Already unsubscribed (with appropriate messaging)

### POST /unsubscribe/{sendId}

Processes the unsubscription request.

**Response:**
- `200 OK`: HTML confirmation page (unsubscribed successfully)
- `404 Not Found`: Invalid or expired sendId
- `410 Gone`: Already unsubscribed (idempotent success)

**Actions:**
1. Look up broadcast_send by sendId
2. Update subscription status to 'unsubscribed'
3. Fire `email_unsubscribed` event to PostHog
4. Render success page

## Page Templates

All unsubscribe pages use inline CSS only (no external stylesheets), are mobile-responsive, and require no JavaScript.

### GET Page (Confirmation)

Minimal, centered layout. Shows "Unsubscribe from [broadcast_name]" heading, the email address, a confirmation message, and a single "Unsubscribe" button that POSTs.

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Unsubscribe</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f5f5f5; }
    .card { background: white; padding: 2rem; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); max-width: 400px; text-align: center; }
    h1 { font-size: 1.25rem; margin-bottom: 0.5rem; }
    .email { color: #666; margin-bottom: 1.5rem; }
    button { background: #dc2626; color: white; border: none; padding: 0.75rem 2rem; border-radius: 6px; font-size: 1rem; cursor: pointer; }
    button:hover { background: #b91c1c; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Unsubscribe from {{broadcast_name}}</h1>
    <p class="email">{{email}}</p>
    <p>Click below to confirm your unsubscription.</p>
    <form method="POST">
      <button type="submit">Unsubscribe</button>
    </form>
  </div>
</body>
</html>
```

### POST Success Page

"You've been unsubscribed" confirmation. No further action needed.

### 404 Page

"This unsubscribe link is not valid."

### 410 Page

"You're already unsubscribed."

## Email Headers

### List-Unsubscribe (RFC 8058)

Every outgoing email must include `List-Unsubscribe` and `List-Unsubscribe-Post` headers for one-click unsubscribe support in email clients (Gmail, Apple Mail, etc.):

```
List-Unsubscribe: <https://hogcaster.app/unsubscribe/{send_id}>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
```

These headers are set in the Inngest send-batch function when constructing the Resend API payload. The `{send_id}` is replaced with the actual `broadcast_send.id` after the send record is created.

**Note:** The List-Unsubscribe-Post header enables RFC 8058 one-click unsubscribe, where the email client can POST directly to the unsubscribe URL without the user visiting a browser page.

### One-Click Unsubscribe Handler

To support RFC 8058, the POST handler should also accept requests without a form body (email clients send `List-Unsubscribe=One-Click` as the body):

```typescript
app.post('/unsubscribe/:sendId', async (req) => {
  // Works for both browser form submission and email client one-click
  const result = await handler.processUnsubscribe(req.params.sendId);
  // ...
});
```

## Flow Documentation

### Unsubscribe Link Generation

When sending emails, include unsubscribe link in the email footer:
```
https://hogcaster.app/unsubscribe/{broadcast_send.id}
```

The `broadcast_send.id` serves as a secure token because:
- UUIDs are unguessable
- Each send has a unique ID
- Links are valid only while the send record exists

### Database Lookup Chain

```
sendId (broadcast_send.id)
    │
    ▼
broadcast_sends
    │ broadcast_id
    ▼
broadcasts

broadcast_sends
    │ email
    ▼
subscriptions (email)
```

### Processing Steps

1. **Validate sendId**: Look up `broadcast_send` by ID
2. **Load context**: Join to get broadcast and subscription
3. **Check subscription state**: If already unsubscribed, return soft error
4. **Update subscription**: Set `status = 'unsubscribed'`, `unsubscribed_at = now()`
5. **Fire PostHog event**: `email_unsubscribed` with properties
6. **Update person**: Set person properties via `$set`

### PostHog Event

```typescript
{
  event: 'email_unsubscribed',
  distinctId: broadcastSend.posthogDistinctId,
  properties: {
    broadcast_id: broadcast.id,
    broadcast_name: broadcast.name,
    email: broadcastSend.email,
    $lib: 'hogcaster',
    $set: {
      email_unsubscribed: true,
      email_unsubscribed_at: '2026-02-04T12:00:00Z',
    },
  },
  timestamp: new Date().toISOString(),
}
```

## Database Queries

### Load Unsubscribe Context

```sql
SELECT
  bs.id AS send_id,
  bs.email,
  bs.posthog_distinct_id,
  bs.broadcast_id,
  b.name AS broadcast_name,
  s.id AS subscription_id,
  s.status AS subscription_status
FROM hogcaster_broadcast_sends bs
JOIN hogcaster_broadcasts b ON bs.broadcast_id = b.id
LEFT JOIN hogcaster_subscriptions s ON s.email = bs.email
WHERE bs.id = $1;
```

### Update Subscription Status

```sql
UPDATE hogcaster_subscriptions
SET
  status = 'unsubscribed',
  unsubscribed_at = NOW(),
  updated_at = NOW()
WHERE email = $1
RETURNING *;
```

### Create Subscription If Not Exists

```sql
INSERT INTO hogcaster_subscriptions (
  posthog_distinct_id,
  email,
  status,
  unsubscribed_at
)
VALUES ($1, $2, 'unsubscribed', NOW())
ON CONFLICT (email)
DO UPDATE SET
  status = 'unsubscribed',
  unsubscribed_at = NOW(),
  updated_at = NOW()
RETURNING *;
```

## CAN-SPAM Compliance

The unsubscribe flow complies with CAN-SPAM requirements:

| Requirement | Implementation |
|-------------|---------------|
| Unsubscribe mechanism | One-click unsubscribe link in every email |
| No auth for unsubscribe | `/unsubscribe/{sendId}` is public (no login required) |
| Process within 10 days | Processed immediately on click |
| Honor for 30+ days | Unsubscribed status persists indefinitely |
| List-Unsubscribe header | RFC 8058 headers on every outgoing email |

## Testing

### Unit Tests

```typescript
describe('UnsubscribeHandler', () => {
  describe('getUnsubscribePage', () => {
    it('returns context for valid sendId', async () => {
      const result = await handler.getUnsubscribePage('valid-send-id');
      expect(result.ok).toBe(true);
      expect(result.value.broadcastSend.email).toBe('user@example.com');
    });

    it('returns SEND_NOT_FOUND for invalid sendId', async () => {
      const result = await handler.getUnsubscribePage('invalid-id');
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('SEND_NOT_FOUND');
    });
  });

  describe('processUnsubscribe', () => {
    it('updates subscription status to unsubscribed', async () => {
      const result = await handler.processUnsubscribe('valid-send-id');
      expect(result.ok).toBe(true);
      expect(result.value.subscription.status).toBe('unsubscribed');
    });

    it('fires email_unsubscribed event to PostHog', async () => {
      await handler.processUnsubscribe('valid-send-id');
      expect(posthog.capture).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'email_unsubscribed' })
      );
    });

    it('is idempotent for already unsubscribed users', async () => {
      await handler.processUnsubscribe('valid-send-id');
      const result = await handler.processUnsubscribe('valid-send-id');
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('ALREADY_UNSUBSCRIBED');
    });
  });
});
```

## Dependencies

- Database client
- PostHog client from `@/modules/posthog-client`
- Result type utilities from `@/lib/result`

## See Also

- [Subscription Manager Spec](./subscription-manager.md) - Core subscription logic
- [Event Forwarder Spec](./event-forwarder.md) - PostHog event format
- [PostHog Client Spec](./posthog-client.md) - Sending events to PostHog
- [Security Spec](../auth/security.md) - CAN-SPAM compliance details
- [Inngest Functions Spec](./inngest-functions.md) - Where List-Unsubscribe headers are set

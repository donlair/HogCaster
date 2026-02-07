# PostHog Client Spec

## Overview

The PostHog client module provides a typed interface for interacting with PostHog's API. It handles:
- Reading cohorts and their members
- Fetching person properties
- Capturing events (email sends, opens, clicks, etc.)

## Public Interface

### Types

```typescript
// Configuration
export interface PostHogConfig {
  apiKey: string;         // Personal API Key (read-only)
  projectApiKey?: string; // Project API Key (write-only, for capture)
  host?: string; // defaults to https://us.posthog.com
  projectId: string;
}

// Core entities
export interface Person {
  id: string;
  distinctId: string;
  properties: Record<string, unknown>;
  createdAt: Date;
}

/**
 * Person properties used by HogCaster for email personalization.
 * Properties come from PostHog person profiles and are accessed
 * via the `properties` field on the Person interface.
 */

// Key properties used by HogCaster:
// | Property      | Type   | Source          | Used For                    |
// |---------------|--------|-----------------|---------------------------  |
// | email         | string | $set / $identify| Recipient email (optional)  |
// | first_name    | string | $set / $identify| Email personalization       |
// | last_name     | string | $set / $identify| Email personalization       |
// | company       | string | $set / $identify| Email personalization       |
// | name          | string | $set / $identify| Email personalization       |

export interface Cohort {
  id: string;  // Cohort ID (TEXT in database)
  name: string;
  description?: string;
  count: number;
  createdAt: Date;
  isStatic: boolean;
  isCalculating: boolean;
  lastCalculation?: Date;
  errorsCalculating?: number;
}

// Pagination
export interface PaginationOptions {
  limit?: number; // default 100, max 1000
  offset?: number;
}

export interface PaginatedResult<T> {
  results: T[];
  next?: string; // URL for next page
  previous?: string;
  count: number;
}

// Events
// Base capture event
export interface CaptureEvent {
  distinctId: string; // Can also be passed inside properties object as an alternative
  event: string;
  properties?: Record<string, unknown>;
  timestamp?: Date;
}

// Typed event interfaces for HogCaster-specific events
export interface CreateAliasEvent extends CaptureEvent {
  event: '$create_alias';
  /**
   * The Target/Surviving ID (e.g., the authenticated User ID).
   * This is the identity that will persist.
   */
  distinctId: string;
  properties: {
    /**
     * The ID to merge *into* the distinctId (e.g., the old Anonymous ID).
     * This ID will be aliased to the distinctId.
     */
    alias: string;
  };
}

export interface EmailSentEvent extends CaptureEvent {
  event: 'email_sent';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    $lib: 'hogcaster';
    $set: { last_email_sent_at: string };
    $set_once: { first_email_sent_at: string };
  };
}

export interface EmailDeliveredEvent extends CaptureEvent {
  event: 'email_delivered';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    $lib: 'hogcaster';
    $set: { last_email_delivered_at: string };
    $set_once: { first_email_delivered_at: string };
  };
}

export interface EmailOpenedEvent extends CaptureEvent {
  event: 'email_opened';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    $lib: 'hogcaster';
    $set: { last_email_opened_at: string };
    $set_once: { first_email_opened_at: string };
  };
}

export interface EmailClickedEvent extends CaptureEvent {
  event: 'email_clicked';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    link_url: string;
    $lib: 'hogcaster';
    $set: { last_email_clicked_at: string };
    $set_once: { first_email_clicked_at: string };
  };
}

export interface EmailBouncedEvent extends CaptureEvent {
  event: 'email_bounced';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    bounce_type: 'hard' | 'soft';
    bounce_reason?: string;
    $lib: 'hogcaster';
    $set: { last_email_bounced_at: string };
    $set_once: { first_email_bounced_at: string };
  };
}

export interface EmailComplainedEvent extends CaptureEvent {
  event: 'email_complained';
  properties: {
    email_id: string;
    broadcast_id: string;
    email: string;
    subject: string;
    $lib: 'hogcaster';
    $set: { last_email_complained_at: string };
    $set_once: { first_email_complained_at: string };
  };
}

export interface EmailUnsubscribedEvent extends CaptureEvent {
  event: 'email_unsubscribed';
  properties: {
    email_id?: string;
    broadcast_id?: string;
    email: string;
    reason: 'user_request' | 'admin';
    $lib: 'hogcaster';
    $set: { last_email_unsubscribed_at: string };
    $set_once: { first_email_unsubscribed_at: string };
  };
}

// Union type for all HogCaster events
export type HogCasterEvent =
  | CreateAliasEvent
  | EmailSentEvent
  | EmailDeliveredEvent
  | EmailOpenedEvent
  | EmailClickedEvent
  | EmailBouncedEvent
  | EmailComplainedEvent
  | EmailUnsubscribedEvent;

export interface BatchCaptureOptions {
  events: CaptureEvent[];
  historicalMigration?: boolean; // Set to true for historical imports to ensure ordered processing (requires 48hr+ old timestamps)
}
```

### Error Types

```typescript
export type PostHogErrorCode =
  | 'UNAUTHORIZED'        // Invalid API key
  | 'NOT_FOUND'           // Cohort/person not found
  | 'RATE_LIMITED'        // Too many requests
  | 'VALIDATION_ERROR'    // Invalid request data
  | 'NETWORK_ERROR'       // Connection failed
  | 'UNKNOWN';            // Unexpected error

export interface PostHogError {
  code: PostHogErrorCode;
  message: string;
  statusCode?: number;
  retryAfter?: number; // seconds, for rate limiting
}
```

### Client Interface

```typescript
export interface PostHogClient {
  // Connection validation
  validateConnection(): Promise<Result<void, PostHogError>>;

  // Cohorts
  listCohorts(): Promise<Result<Cohort[], PostHogError>>;

  getCohort(cohortId: string): Promise<Result<Cohort, PostHogError>>;

  getCohortMembers(
    cohortId: string,
    options?: PaginationOptions
  ): Promise<Result<PaginatedResult<Person>, PostHogError>>;

  // Convenience method to iterate all members
  getAllCohortMembers(
    cohortId: string
  ): AsyncGenerator<Result<Person[], PostHogError>>;

  // Persons
  getPerson(distinctId: string): Promise<Result<Person, PostHogError>>;

  getPersonsByIds(
    distinctIds: string[]
  ): Promise<Result<Person[], PostHogError>>;

  // Events
  capture(event: CaptureEvent): Promise<Result<void, PostHogError>>;

  captureBatch(
    options: BatchCaptureOptions
  ): Promise<Result<void, PostHogError>>;
}
```

### Factory Function

```typescript
export function createPostHogClient(config: PostHogConfig): PostHogClient;
```

## Person Properties and Variable Substitution

### Person Properties

PostHog person profiles contain properties set via `$set` / `$identify` events. HogCaster reads these properties when fetching cohort members and passes them to the email renderer for template variable substitution.

Key properties used by HogCaster:

| Property | Type | Used For |
|----------|------|----------|
| `email` | string | Recipient address and `{{email}}` variable |
| `first_name` | string | `{{first_name}}` personalization |
| `last_name` | string | `{{last_name}}` personalization |
| `name` | string | `{{name}}` full name |
| `company` | string | `{{company}}` personalization |

**Person Property Size Limit:** Each person record in PostHog has a **512KB total size limit** for all properties combined. Property updates that would exceed this limit are rejected by PostHog. This is unlikely to be an issue for typical use cases, but may be relevant if:
- HogCaster processes high volumes of email events for the same person
- The PostHog project sets many additional custom properties per person
- Large nested objects or arrays are stored in person properties

### Variable Substitution Mapping

Template variables in broadcast content resolve to person properties:

| Template Syntax | Resolution Path | Example Value |
|----------------|-----------------|---------------|
| `{{email}}` | `recipient.properties.email` | `jane@acme.com` |
| `{{first_name}}` | `recipient.properties.first_name` | `Jane` |
| `{{last_name}}` | `recipient.properties.last_name` | `Doe` |
| `{{company}}` | `recipient.properties.company` | `Acme Corp` |
| `{{properties.X}}` | `recipient.properties.X` | (any custom property) |

Missing properties resolve to an empty string. See [Email Renderer Spec](./email-renderer.md) for rendering details.

### Properties Flow

```typescript
// How person properties flow into email rendering:
const cohortMembers = await posthog.getAllCohortMembers(cohortId);

for await (const batch of cohortMembers) {
  for (const person of batch.value) {
    // person.properties contains all PostHog person properties
    const email = person.properties.email as string | undefined;
    
    // Skip recipients without an email address
    if (!email) {
      console.warn(`Skipping person ${person.distinctId}: no email address found`);
      continue;
    }

    const rendered = renderer.renderTemplate(htmlTemplate, {
      email,
      first_name: person.properties.first_name,
      company: person.properties.company,
      ...person.properties, // all properties available
    });
  }
}
```

## Usage Examples

### Connection Validation (Setup Flow)

```typescript
import { createPostHogClient } from '@/modules/posthog-client';

const posthog = createPostHogClient({
  apiKey: config.POSTHOG_API_KEY,
  projectId: config.POSTHOG_PROJECT_ID,
});

// Validate connection during setup
const validationResult = await posthog.validateConnection();
if (!validationResult.ok) {
  console.error('PostHog connection failed:', validationResult.error.message);
  // Handle invalid API key or connection issues
  return;
}
console.log('PostHog connection validated successfully');
```

### Basic Usage

```typescript
import { createPostHogClient } from '@/modules/posthog-client';

const posthog = createPostHogClient({
  apiKey: config.POSTHOG_API_KEY,
  projectId: config.POSTHOG_PROJECT_ID,
});

// Get cohort details
const cohortResult = await posthog.getCohort('123');
if (cohortResult.ok) {
  const cohort = cohortResult.value;
  // Dynamic cohort counts may be up to 24 hours stale. 
  // If isCalculating is true, the count is currently being updated.
  console.log(`Cohort ${cohort.name} has ${cohort.count} members (Calculating: ${cohort.isCalculating})`);
}

// Get cohort members (cohort ID is a string)
const result = await posthog.getCohortMembers('123', { limit: 100 });
if (!result.ok) {
  console.error('Failed:', result.error.message);
  return;
}

// Note: result.value.count may be stale for dynamic cohorts if result.value.isCalculating is true.
console.log(`Found ${result.value.count} members`);
```

### Iterating All Members

```typescript
// Automatically handles pagination (cohort ID is a string)
for await (const batch of posthog.getAllCohortMembers(cohortId)) {
  if (!batch.ok) {
    console.error('Batch failed:', batch.error);
    continue;
  }
  for (const person of batch.value) {
    await processRecipient(person);
  }
}
```

### Capturing Events

```typescript
// Single event
await posthog.capture({
  distinctId: 'user_123',
  event: 'email_sent',
  properties: {
    broadcastId: 'bc_456',
    subject: 'Weekly Newsletter',
  },
});

// Batch events
await posthog.captureBatch({
  events: recipients.map(r => ({
    distinctId: r.distinctId,
    event: 'email_sent',
    properties: { broadcastId },
  })),
});
```

## Implementation Notes

### Connection Validation and Scope Checking

The `validateConnection()` method tests the PostHog API connection **and** verifies required scopes:

```typescript
async function validateConnection(): Promise<Result<void, PostHogError>> {
  try {
    // Test cohort:read scope by listing cohorts
    const response = await fetch(
      `${this.host}/api/environments/${this.projectId}/cohorts?limit=1`,
      { headers: { Authorization: `Bearer ${this.apiKey}` } }
    );

    if (response.status === 401) {
      return err({ code: 'UNAUTHORIZED', message: 'Invalid API key', statusCode: 401 });
    }

    if (response.status === 403) {
      return err({
        code: 'UNAUTHORIZED',
        message: 'API key is missing required scopes. Ensure cohort:read and person:read are enabled.',
        statusCode: 403,
      });
    }

    if (!response.ok) {
      return err({
        code: 'UNKNOWN',
        message: `PostHog API returned ${response.status}`,
        statusCode: response.status,
      });
    }

    return ok(undefined);
  } catch (error) {
    return err({ code: 'NETWORK_ERROR', message: 'Failed to connect to PostHog' });
  }
}
```

**Required scopes:** `cohort:read`, `person:read`. (`event:write` is not required on the Personal API Key as capture uses the Project API Key). See [Security Spec](../auth/security.md#posthog-api-key-requirements) for the full scope table.

Use this during setup flow to validate user-provided credentials before saving.

### Authentication

Uses two types of keys depending on the endpoint:

1. **Personal API Key** (Read-Only):
   - Header: `Authorization: Bearer <personal_api_key>` (recommended)
   - Alternative: Pass in request body as `{"personal_api_key": "key"}` for POST requests
   - If both methods provided, Bearer header takes precedence
   - Used for: Reading cohorts, persons, and properties
   - Required scopes: `cohort:read`, `person:read`

2. **Project API Key** (Write-Only):
   - Passed in request body: `{ "api_key": "<project_api_key>" }`
   - Used for: Capturing events (`/capture`, `/batch`)
   - Safe for public clients (though HogCaster uses it server-side)

**Note:** The Personal API Key is **never** used for capture, and the Project API Key is **never** used for reading data. This strict separation enhances security.

### Rate Limiting

PostHog has rate limits that vary by endpoint. The client should:
1. Respect `Retry-After` headers
2. Return `RATE_LIMITED` error with `retryAfter` value
3. Not implement automatic retries (let Inngest handle that)

### Pagination

For `getCohortMembers`:
- Default page size: 100
- Maximum page size: 1000
- Use `offset` for pagination
- Total count available in response

#### Pagination Strategy for Large Cohorts

When using `getAllCohortMembers()` for large cohorts (10,000+ members):

1. **Batch Size**: Use page size of 1000 (maximum allowed) to minimize API calls
2. **Memory Efficiency**: Process batches as they arrive rather than collecting all members in memory
3. **Error Handling**: Each batch yields a Result; handle failures per-batch to allow partial progress
4. **Rate Limiting**: The generator respects rate limits between pages automatically

```typescript
// Optimal pattern for large cohorts
let processedCount = 0;
for await (const batch of posthog.getAllCohortMembers(cohortId)) {
  if (!batch.ok) {
    // Log error but continue with next batch if possible
    console.error(`Batch at offset ${processedCount} failed:`, batch.error);
    if (batch.error.code === 'RATE_LIMITED') {
      // Wait and retry logic handled by caller (e.g., Inngest)
      throw batch.error;
    }
    continue;
  }

  // Process batch immediately rather than accumulating
  await processBatch(batch.value);
  processedCount += batch.value.length;

  // Optional: yield control for very large cohorts
  if (processedCount % 10000 === 0) {
    console.log(`Processed ${processedCount} members...`);
  }
}
```

### Event Capture

- Use batch API when sending multiple events
- Include `$lib` property to identify source as HogCaster
- Timestamps should be ISO 8601 format
- **Silent Failures**: PostHog silently drops events (returning 200 OK) if `event` is missing or `distinct_id` is empty/null. The client *must* validate these fields before sending, as the API response will not indicate failure.
- **Spike Detection Monitoring**: PostHog monitors capture volume for unusual usage spikes. When detected, it sends billing alerts to organization admins but does **not** throttle or reject requests. Normal HogCaster broadcast operations should not trigger alerts, but be aware that sustained high-volume sending (e.g., migrating historical data) may generate notifications.
- **Historical Backfills**: When importing past events (e.g. syncing old email logs), set `historicalMigration: true` in `BatchCaptureOptions`. This adds the `historical_migration` flag to the payload, instructing PostHog to process events in chronological order rather than arrival order. This is important for maintaining accurate event sequences in analytics. Note that event timestamps must be at least 48 hours in the past for this flag to be effective.

#### Optimal Batch Sizes for captureBatch

When using `captureBatch()`:

- **Recommended batch size**: 100-500 events per request
- **Maximum batch size**: 1000 events (PostHog limit)
- **Payload size limit**: ~5MB per request

Guidelines:
1. **Small events** (minimal properties): Use batches of 500-1000
2. **Large events** (rich properties, long strings): Use batches of 100-200
3. **Mixed workloads**: Default to 250 events per batch

```typescript
// Recommended batching pattern
const BATCH_SIZE = 250;
const chunks = chunkArray(events, BATCH_SIZE);

for (const chunk of chunks) {
  const result = await posthog.captureBatch({ events: chunk });
  if (!result.ok) {
    if (result.error.code === 'RATE_LIMITED') {
      // Reduce batch size and retry
      const smallerChunks = chunkArray(chunk, BATCH_SIZE / 2);
      // ... retry logic
    }
  }
}
```

## API Endpoints Reference

### Base URL

| Instance Type | Base URL |
|--------------|----------|
| PostHog Cloud (US) | `https://us.posthog.com` |
| PostHog Cloud (EU) | `https://eu.posthog.com` |
| Self-hosted | User-provided `instance_url` from `posthog_connections` table |

The base URL is configured via `PostHogConfig.host` and defaults to `https://us.posthog.com`.

### Endpoint Table

| Method | Path | Key Type | Required Scope | Used By |
|--------|------|----------|---------------|---------|
| `GET` | `/api/environments/:projectId/cohorts` | Personal | `cohort:read` | `listCohorts()`, `validateConnection()` |
| `GET` | `/api/environments/:projectId/cohorts/:cohortId` | Personal | `cohort:read` | `getCohort()` |
| `GET` | `/api/environments/:projectId/cohorts/:cohortId/persons` | Personal | `person:read` | `getCohortMembers()`, `getAllCohortMembers()` |
| `GET` | `/api/environments/:projectId/persons` | Personal | `person:read` | `getPerson()` (with `distinct_id` filter) |
| `GET` | `/api/environments/:projectId/persons/:id` | Personal | `person:read` | `getPersonsByIds()` |
| `POST` | `/capture` | Project | N/A | `capture()` |
| `POST` | `/batch` | Project | N/A | `captureBatch()` |

**Note on Events API:** PostHog's Events API (for reading event data) is deprecated in favor of batch exports. HogCaster does not use the Events API — it only uses the Capture API (`/capture` and `/batch`) for *writing* events to PostHog. This distinction is documented here to avoid confusion about migration needs.

### Authentication Headers

- **Personal API Key:** `Authorization: Bearer <personal_api_key>` (recommended). Can alternatively be passed in request body as `personal_api_key` field for POST requests.
- **Project API Key:** Passed in JSON body as `api_key` field (no header)

## Testing

### Unit Tests

Mock HTTP responses to test:
- Successful API calls
- Error responses (401, 404, 429)
- Pagination handling
- Batch event formatting

### Test Doubles

```typescript
export function createMockPostHogClient(
  overrides?: Partial<PostHogClient>
): PostHogClient {
  return {
    validateConnection: async () => ({ ok: true, value: undefined }),
    listCohorts: async () => ({ ok: true, value: [] }),
    getCohort: async () => ({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }),
    getCohortMembers: async () => ({ ok: true, value: { results: [], count: 0 } }),
    getAllCohortMembers: async function* () {},
    getPerson: async () => ({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found' } }),
    getPersonsByIds: async () => ({ ok: true, value: [] }),
    capture: async () => ({ ok: true, value: undefined }),
    captureBatch: async () => ({ ok: true, value: undefined }),
    ...overrides,
  };
}
```

## Dependencies

- HTTP client (fetch or similar)
- Result type utilities from `@/lib/result`

## See Also

- [PostHog API Research](../../research/posthog.md)
- [Event Forwarder Spec](./event-forwarder.md) - Transforms webhook events to PostHog format
- [Inngest Functions Spec](./inngest-functions.md) - Orchestrates cohort member fetching and event capture
- [API Endpoints Spec](../api/endpoints.md) - Cohort and broadcast endpoints
- [Data Schema Spec](../data/schema.md) - `posthog_connections` table
- [Encryption Spec](../data/encryption.md) - API key stored via Supabase Vault
- [Observability Spec](../ops/observability.md) - Logging for API calls and errors

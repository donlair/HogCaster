# PostHog API Research Document

This document covers the PostHog API endpoints and best practices for integration, based on official PostHog documentation.

## Table of Contents

1. [Authentication](#authentication)
2. [API Domains](#api-domains)
3. [Cohorts API](#cohorts-api)
4. [Persons API](#persons-api)
5. [Capture API](#capture-api)
6. [Rate Limits and Pagination](#rate-limits-and-pagination)
7. [Best Practices for Bulk Operations](#best-practices-for-bulk-operations)
8. [Bulk Cohort Member Retrieval](#8-bulk-cohort-member-retrieval)
9. [Cohort Count API](#9-cohort-count-api)
10. [Recommended Scopes for HogCaster](#10-recommended-scopes-for-hogcaster)
11. [TypeScript/Bun Bulk Cohort Member Fetching](#11-typescriptbun-bulk-cohort-member-fetching)
12. [Person Property Fetch Strategy](#12-person-property-fetch-strategy)
13. [Error Handling Strategies](#13-error-handling-strategies)
14. [Email Event Capture Examples](#14-email-event-capture-examples)
15. [Scope Validation on Connection Setup](#15-scope-validation-on-connection-setup)

---

## Authentication

PostHog uses two types of API keys depending on the endpoint type:

### Project API Key (Write-Only)

- Used for **public POST-only endpoints** (event capture, feature flag evaluation)
- Found in: Project Settings > General Settings
- Safe to use in frontend code (write-only, cannot read data)
- Used with the Capture API (`/i/v0/e/` and `/batch`)

### Personal API Key (Read/Write)

- Used for **private endpoints** (reading data, managing resources)
- Found in: User Account > Personal API Keys Settings
- **Must be kept private** - never use in frontend code
- Can have scoped permissions for security

#### Creating a Personal API Key

1. Go to the **Personal API keys** section in your [account settings](https://us.posthog.com/settings/user-api-keys)
2. Click "Create personal API key"
3. Add a name and select required scopes
4. Click "Create key" and **save the value immediately** (shown only once)

#### Available Scopes

Select only the scopes you need (security best practice). PostHog has **130 total scopes** (65 objects x read/write). Common scopes relevant to HogCaster:

| Scope | Description |
|-------|-------------|
| `person:read` | Read person data |
| `cohort:read` | Read cohort data |
| `project:read` | Read project information |
| `organization:read` | Read organization information |
| `feature_flag:read` | Read feature flags |
| `feature_flag:write` | Modify feature flags |
| `query:read` | Query data via HogQL |

See the [PostHog Personal API Keys settings](https://us.posthog.com/settings/user-api-keys) for the full list. There is a limit of **10 personal API keys per user**.

#### Authentication Methods

Personal API keys can be used in two ways:

```bash
# 1. Bearer Token (Recommended)
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  https://us.posthog.com/api/projects/:project_id/cohorts/

# 2. Request Body (for POST requests)
curl -X POST https://us.posthog.com/api/endpoint \
  -d '{"personal_api_key": "your_key", ...}'
```

**Note:** If both methods are provided, the Bearer header takes precedence.

#### Key Security

- **Personal API keys must never be used in frontend code.**
- Keys are deleted when the associated user is deleted
- PostHog participates in GitHub's secret scanning program. Key prefixes and their handling:

| Prefix | Key Type | Action on Exposure |
|--------|----------|-------------------|
| `phx_` | Personal API key | Admins notified, key auto-revoked |
| `phs_` | Secret key (feature flag local evaluation) | Admins notified |
| `pha_` | OAuth access token | Admins notified |
| `phr_` | OAuth refresh token | Admins notified |

---

## API Domains

Use the correct domain based on your PostHog deployment:

| Deployment | Public Endpoints (Capture) | Private Endpoints (API) |
|------------|---------------------------|------------------------|
| US Cloud | `https://us.i.posthog.com` | `https://us.posthog.com` |
| EU Cloud | `https://eu.i.posthog.com` | `https://eu.posthog.com` |
| Self-hosted | Your domain | Your domain |

---

## Cohorts API

Cohorts are lists of users who share common characteristics or behaviors.

### Types of Cohorts

- **Dynamic Cohorts**: Automatically updated based on conditions (events, properties). Recalculated approximately every 24 hours.
- **Static Cohorts**: Fixed lists created from insights, CSV uploads, or duplicating dynamic cohorts

### List All Cohorts

**Endpoint**: `GET /api/projects/:project_id/cohorts/`

**Required Scope**: `cohort:read`

```bash
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/"
```

**Python Example**:

```python
import requests

api_key = "your_personal_api_key"
project_id = "your_project_id"

response = requests.get(
    f"https://us.posthog.com/api/projects/{project_id}/cohorts/",
    headers={"Authorization": f"Bearer {api_key}"}
)

cohorts = response.json()
for cohort in cohorts.get("results", []):
    print(f"ID: {cohort['id']}, Name: {cohort['name']}")
```

**Response Structure**:

```json
{
  "count": 10,
  "next": "https://us.posthog.com/api/projects/:project_id/cohorts/?offset=100",
  "previous": null,
  "results": [
    {
      "id": 123,
      "name": "Active Users",
      "description": "Users active in last 7 days",
      "created_at": "2024-01-15T10:30:00Z",
      "created_by": {...},
      "is_static": false,
      "count": 5000
    }
  ]
}
```

### Create Cohort

**Endpoint**: `POST /api/projects/:project_id/cohorts/`

**Required Scope**: `cohort:write`

```bash
curl -X POST \
  -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  -H "Content-Type: application/json" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/" \
  -d '{"name": "My Cohort", "is_static": true}'
```

### Get Cohort Details

**Endpoint**: `GET /api/projects/:project_id/cohorts/:cohort_id/`

```bash
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/$COHORT_ID/"
```

### Get Cohort Members (Persons in a Specific Cohort)

**Endpoint**: `GET /api/projects/:project_id/cohorts/:cohort_id/persons/`

**Required Scopes**: `person:read`, `cohort:read`

Returns paginated list of persons who are members of the specified cohort, including their full person properties.

**Parameters**:

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | integer | Number of results per page (default: 100) |
| `offset` | integer | Pagination offset |

```bash
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/$COHORT_ID/persons/?limit=100"
```

**Response Structure**:

```json
{
  "count": 5000,
  "next": "https://us.posthog.com/api/projects/:project_id/cohorts/:cohort_id/persons/?offset=100",
  "previous": null,
  "results": [
    {
      "id": "01234567-89ab-cdef-0123-456789abcdef",
      "name": "user@example.com",
      "distinct_ids": ["user@example.com"],
      "properties": {
        "email": "user@example.com",
        "first_name": "Jane",
        "last_name": "Doe",
        "company": "Acme Corp",
        "$os": "Mac OS X",
        "$browser": "Chrome",
        "$geoip_country_name": "United States",
        "$geoip_city_name": "San Francisco",
        "$initial_referrer": "https://google.com",
        "plan": "pro",
        "signed_up_at": "2024-06-15T10:30:00Z"
      },
      "created_at": "2024-06-15T10:30:00.000Z"
    }
  ]
}
```

**Note:** The `properties` object varies per person. The fields shown are examples of common custom and system properties, not a fixed schema. The `uuid` field is **not** included in the response (it is excluded by the API serializer). An `email` field (extracted from properties) is returned at the top level if available.

### Remove Person from Static Cohort

**Endpoint**: `PATCH /api/projects/:project_id/cohorts/:cohort_id/remove_person_from_static_cohort/`

```bash
curl -X PATCH \
  -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  -H "Content-Type: application/json" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/$COHORT_ID/remove_person_from_static_cohort/" \
  -d '{"person_id": "person_uuid_here"}'
```

### Add Person to Static Cohort

**Endpoint**: `PATCH /api/projects/:project_id/cohorts/:cohort_id/add_persons_to_static_cohort/`

**Required Scope**: `cohort:write`

```bash
curl -X PATCH \
  -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  -H "Content-Type: application/json" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/$COHORT_ID/add_persons_to_static_cohort/" \
  -d '{"person_id": "person_uuid_here"}'
```

### Creating Static Cohorts via CSV

Static cohorts can be created by uploading a CSV file:

**CSV Format Requirements**:

- **Single column**: One distinct ID per row (no header required)
- **Multi-column**: Include a header row with one of the valid identifier columns

**Valid CSV column headers:**

| Header | Description |
|--------|-------------|
| `distinct_id`, `distinct-id` | Match by distinct ID |
| `person_id`, `person-id`, `Person.id` | Match by PostHog person UUID |
| `email`, `e-mail` | Match by email address |

**Resolution priority**: `person_id` > `distinct_id` > `email`

```csv
distinct_id
user@example.com
another_user_123
third_user_456
```

**Important**: The person profile for each identifier must already exist in PostHog.

### Delete Cohort

Cohorts use soft delete - set `deleted` to `true` via PATCH:

```bash
curl -X PATCH \
  -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  -H "Content-Type: application/json" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/cohorts/$COHORT_ID/" \
  -d '{"deleted": true}'
```

---

## Persons API

> **Note:** PostHog docs now use `/api/environments/:project_id/` as the **primary** path prefix for all endpoints. The `/api/projects/:project_id/` path continues to work as a backward-compatible alias. This document uses the `projects` path for consistency, but both are interchangeable.

Persons represent users in PostHog with associated properties and distinct IDs.

### List Persons

**Endpoint**: `GET /api/projects/:project_id/persons/`

**Required Scope**: `person:read`

**Parameters**:

| Parameter | Type | Description |
|-----------|------|-------------|
| `distinct_id` | string | Filter by distinct ID |
| `email` | string | Filter by email |
| `search` | string | Search across person data |
| `properties` | array | Filter by person properties (JSON) |
| `format` | string | Response format: `json` or `csv` |
| `limit` | integer | Number of results (default: 100) |
| `offset` | integer | Pagination offset |

```bash
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/persons/"
```

### Filter Persons by Properties

```bash
# Filter for users with $initial_os = "Linux"
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/persons/?properties=%5B%7B%22key%22%3A%22%24initial_os%22%2C%22value%22%3A%5B%22Linux%22%5D%2C%22operator%22%3A%22exact%22%2C%22type%22%3A%22person%22%7D%5D"
```

**Python Example**:

```python
import requests
import json

api_key = "your_personal_api_key"
project_id = "your_project_id"

# Filter by property
properties_filter = [
    {
        "key": "$initial_os",
        "value": ["Linux"],
        "operator": "exact",
        "type": "person"
    }
]

response = requests.get(
    f"https://us.posthog.com/api/projects/{project_id}/persons/",
    headers={"Authorization": f"Bearer {api_key}"},
    params={"properties": json.dumps(properties_filter)}
)

persons = response.json()
for person in persons.get("results", []):
    print(f"ID: {person['id']}, Properties: {person['properties']}")
```

### Get Specific Person by ID

**Endpoint**: `GET /api/projects/:project_id/persons/:id/`

```bash
curl -H "Authorization: Bearer $POSTHOG_PERSONAL_API_KEY" \
  "https://us.posthog.com/api/projects/$PROJECT_ID/persons/$PERSON_ID/"
```

### Search for Persons

```python
# Search by email or distinct_id
response = requests.get(
    f"https://us.posthog.com/api/projects/{project_id}/persons/",
    headers={"Authorization": f"Bearer {api_key}"},
    params={"search": "user@example.com"}
)
```

### Bulk Delete Persons

**Endpoint**: `POST /api/projects/:project_id/persons/bulk_delete/`

**Required Scope**: `person:write`

Delete up to 1000 persons per request by PostHog person IDs or distinct IDs.

**ID parameters** (provide one or both):

| Parameter | Type | Description |
|-----------|------|-------------|
| `distinct_ids` | string[] | Array of distinct IDs (max 1000) |
| `ids` | string[] | Array of PostHog person UUIDs (max 1000) |

**Additional parameters:**

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `delete_events` | boolean | `false` | Also delete events associated with these persons |
| `delete_recordings` | boolean | `false` | Also delete session recordings for these persons |
| `keep_person` | boolean | `false` | Keep the person record but delete associated data |

```python
import requests

api_key = "your_personal_api_key"
project_id = "your_project_id"

# Delete by distinct IDs
response = requests.post(
    f"https://us.posthog.com/api/projects/{project_id}/persons/bulk_delete/",
    headers={
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json"
    },
    json={
        "distinct_ids": ["user1@example.com", "user2@example.com"]
    }
)
```

**Note**: Only events captured before the delete request will be removed. Event deletion is **not immediate** — it is batched and runs at 5AM UTC every Sunday.

### Person Properties

Person properties can be:
- Strings
- Booleans
- Numbers
- Objects (nested properties accessible via SQL expressions)
- Arrays

### Standard Person Properties

#### Initial Person Properties (Set Once on First Event)

> **Important:** Properties like `$os`, `$browser`, `$browser_version` are **event-level** properties, not person properties. The corresponding **person** properties use the `$initial_` prefix and are set once on the person's first event. When filtering persons via the API, use the `$initial_*` variants with `"type": "person"`.

| Property | Type | Description |
|----------|------|-------------|
| `$initial_os` | string | Operating system on first visit (e.g., "Mac OS X", "Windows") |
| `$initial_browser` | string | Browser on first visit (e.g., "Chrome", "Firefox") |
| `$initial_browser_version` | string | Browser version on first visit |
| `$initial_referrer` | string | First referrer URL |
| `$initial_referring_domain` | string | First referring domain |
| `$initial_current_url` | string | URL of first visit |
| `$initial_utm_source` | string | UTM source on first visit |
| `$geoip_country_name` | string | Country from IP geolocation |
| `$geoip_city_name` | string | City from IP geolocation |
| `$geoip_time_zone` | string | Timezone from IP geolocation |

#### Common Custom Properties (Set via $set / $identify)

| Property | Type | Description |
|----------|------|-------------|
| `email` | string | User's email address |
| `first_name` | string | User's first name |
| `last_name` | string | User's last name |
| `name` | string | User's full name |
| `company` | string | Company/organization name |
| `plan` | string | Subscription plan |

#### Example Person Object

```json
{
  "id": "01234567-89ab-cdef-0123-456789abcdef",
  "distinct_ids": ["user@example.com"],
  "properties": {
    "email": "user@example.com",
    "first_name": "Jane",
    "last_name": "Doe",
    "company": "Acme Corp",
    "$os": "Mac OS X",
    "$browser": "Chrome",
    "$geoip_country_name": "United States",
    "$geoip_city_name": "San Francisco",
    "plan": "pro"
  },
  "created_at": "2024-06-15T10:30:00.000Z"
}
```

#### Property Access in HogCaster

Person properties flow from PostHog into HogCaster's email template variable substitution:

| Template Syntax | Resolution Path |
|----------------|-----------------|
| `{{email}}` | `person.properties.email` |
| `{{first_name}}` | `person.properties.first_name` |
| `{{last_name}}` | `person.properties.last_name` |
| `{{company}}` | `person.properties.company` |
| `{{properties.X}}` | `person.properties.X` (any custom property) |

---

## Capture API

The Capture API is used to send events to PostHog.

### Endpoints

| Endpoint | Purpose |
|----------|---------|
| `/i/v0/e/` | Single event capture |
| `/batch/` | Batch event capture |

**Note:** By default, events captured via the API are identified events (they create/update person profiles). To capture anonymous events, set `$process_person_profile: false` in properties.

### Single Event Capture

**Required Fields**:

| Field | Type | Description |
|-------|------|-------------|
| `api_key` | string | Project API key |
| `event` | string | Event name |
| `distinct_id` | string | User identifier (can also be placed inside `properties`) |

**Optional Fields**:

| Field | Type | Description |
|-------|------|-------------|
| `properties` | object | Custom event properties |
| `timestamp` | string | ISO 8601 format (defaults to current time) |

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  https://us.i.posthog.com/i/v0/e/ \
  -d '{
    "api_key": "phc_your_project_api_key",
    "event": "user_signed_up",
    "distinct_id": "user@example.com",
    "properties": {
      "plan": "premium",
      "signup_source": "organic"
    },
    "timestamp": "2024-01-15T10:30:00Z"
  }'
```

### Batch Event Capture

Send multiple events in one request. No limit on event count, but request body must be under 20MB.

**Note:** For historical data migrations, set `"historical_migration": true` in the batch payload to ensure ordered processing. Event timestamps must be **at least 48 hours before the import time** when using this flag.

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  https://us.i.posthog.com/batch/ \
  -d '{
    "api_key": "phc_your_project_api_key",
    "batch": [
      {
        "event": "page_view",
        "properties": {
          "distinct_id": "user1@example.com",
          "page": "/home"
        }
      },
      {
        "event": "button_click",
        "properties": {
          "distinct_id": "user2@example.com",
          "button_name": "signup"
        }
      }
    ]
  }'
```

### Special Event Types

#### Identify Event ($identify)

Update person properties:

```bash
curl -X POST \
  -H "Content-Type: application/json" \
  https://us.i.posthog.com/i/v0/e/ \
  -d '{
    "api_key": "phc_your_project_api_key",
    "event": "$identify",
    "distinct_id": "user@example.com",
    "properties": {
      "$set": {
        "email": "user@example.com",
        "name": "John Doe",
        "plan": "premium"
      }
    }
  }'
```

#### $set vs $set_once

| Property | Behavior |
|----------|----------|
| `$set` | Always overwrites the property value |
| `$set_once` | Only sets if property has never been set |

Use `$set_once` for immutable data like `first_visit_url` or `signup_date`.

#### Set Event ($set)

PostHog also supports a dedicated `$set` event for updating person properties without the identity-linking semantics of `$identify`:

```json
{
  "api_key": "phc_your_project_api_key",
  "event": "$set",
  "distinct_id": "user@example.com",
  "properties": {
    "$set": { "last_email_delivered_at": "2026-02-04T..." }
  }
}
```

This is useful when you only want to update properties (e.g., from webhook handlers) without triggering identity resolution.

#### Anonymous Events

By default, captured events are identified. For anonymous events:

```json
{
  "api_key": "phc_your_project_api_key",
  "event": "page_view",
  "distinct_id": "anonymous_session_id",
  "properties": {
    "$process_person_profile": false
  }
}
```

#### Alias Event ($create_alias)

Link two distinct IDs to the same person. The `distinct_id` is the **target/surviving** ID, and the `alias` property is the ID that gets **merged into** `distinct_id`:

```json
{
  "api_key": "phc_your_project_api_key",
  "event": "$create_alias",
  "distinct_id": "target_surviving_id",
  "properties": {
    "alias": "id_to_merge_into_target"
  }
}
```

### Response Handling

A `200 OK` response means:
- PostHog received the payload
- Format is correct
- Project API key is valid

**Important**: A 200 response does NOT guarantee event ingestion. Invalid events are silently dropped to ensure low latency. Events are dropped when:
- The event name is missing
- The `distinct_id` is missing
- The `distinct_id` is empty

---

## Rate Limits and Pagination

### Rate Limits

Rate limits apply to requests authenticated with personal API keys. They apply to the **entire team** (all users in your organization).

| Endpoint Type | Rate Limit |
|--------------|------------|
| Public POST-only (`/i/v0/e/`, `/flags`) | **No rate limit** (spike detection sends billing alerts but does not throttle) |
| Analytics endpoints (insights, persons, recordings) | 240/min, 1200/hour |
| Query endpoint | 240/min, 2400/hour, **3 concurrent**, 10s execution timeout |
| Feature flag local evaluation | 600/min |
| Other CRUD endpoints | 480/min, 4800/hour |

### Pagination

Paginated responses include `next` and `previous` URLs:

```json
{
  "count": 5000,
  "next": "https://us.posthog.com/api/projects/:id/persons/?offset=100",
  "previous": null,
  "results": [...]
}
```

**Default Limits**:
- Standard endpoints: usually 100 results per page (sometimes 500 or 1000 depending on the endpoint)
- Query API: Up to 50,000 rows with custom LIMIT

### Efficient Pagination (Timestamp-based)

For large datasets, avoid OFFSET-based pagination. Use timestamp-based pagination instead:

```python
import requests
from datetime import datetime

api_key = "your_personal_api_key"
project_id = "your_project_id"

last_timestamp = None
all_results = []

while True:
    params = {"limit": 100}
    if last_timestamp:
        params["after"] = last_timestamp

    response = requests.get(
        f"https://us.posthog.com/api/projects/{project_id}/events/",
        headers={"Authorization": f"Bearer {api_key}"},
        params=params
    )

    data = response.json()
    results = data.get("results", [])

    if not results:
        break

    all_results.extend(results)
    last_timestamp = results[-1]["timestamp"]

    if not data.get("next"):
        break
```

**Why timestamp-based pagination is better**:
- Constant performance regardless of dataset size
- Uses indexes efficiently
- Scales to millions of rows

### Events API Restrictions

> **Warning: The Events API is deprecated.** PostHog recommends migrating to data pipeline batch exports. The API is due for removal at a future date.

The Events API has specific limitations:
- Pagination offset max: 50,000
- Without `after` parameter: only last 24 hours returned
- Max range between `before` and `after`: 1 year

---

## Best Practices for Bulk Operations

### Batch Event Capture

For high-volume event ingestion, use the `/batch/` endpoint:

```python
import requests
import time

api_key = "phc_your_project_api_key"
events = []  # Your events list

# Batch events (stay under 20MB)
BATCH_SIZE = 500

for i in range(0, len(events), BATCH_SIZE):
    batch = events[i:i + BATCH_SIZE]

    response = requests.post(
        "https://us.i.posthog.com/batch/",
        json={
            "api_key": api_key,
            "batch": batch
        }
    )

    if response.status_code != 200:
        print(f"Batch {i // BATCH_SIZE} failed: {response.text}")

    # Small delay between batches (optional, no rate limit)
    time.sleep(0.1)
```

### Caching and Scheduled Batching

For high-volume APIs, cache events and send in batches:

```python
import time
from collections import deque
import threading
import requests

class EventBatcher:
    def __init__(self, api_key, flush_interval=60, batch_size=500):
        self.api_key = api_key
        self.events = deque()
        self.flush_interval = flush_interval
        self.batch_size = batch_size
        self._start_flush_thread()

    def capture(self, event, distinct_id, properties=None):
        self.events.append({
            "event": event,
            "properties": {
                "distinct_id": distinct_id,
                **(properties or {})
            }
        })

        # Flush if batch is full
        if len(self.events) >= self.batch_size:
            self._flush()

    def _flush(self):
        if not self.events:
            return

        batch = []
        while self.events and len(batch) < self.batch_size:
            batch.append(self.events.popleft())

        requests.post(
            "https://us.i.posthog.com/batch/",
            json={"api_key": self.api_key, "batch": batch}
        )

    def _start_flush_thread(self):
        def flush_loop():
            while True:
                time.sleep(self.flush_interval)
                self._flush()

        thread = threading.Thread(target=flush_loop, daemon=True)
        thread.start()

# Usage
batcher = EventBatcher("phc_your_api_key")
batcher.capture("api_request", "user123", {"endpoint": "/api/data"})
```

### Sampling for High-Volume APIs

Use feature flags to sample events:

```python
import random

SAMPLE_RATE = 0.1  # 10% of events

def should_track():
    return random.random() < SAMPLE_RATE

# In your API handler
if should_track():
    posthog.capture("api_request", distinct_id, properties)
```

### Large Data Exports

For exporting large amounts of data:

1. **Use Batch Exports** - Built-in feature for scheduled exports
2. **Use the Query API** with pagination
3. **Avoid the deprecated Events API** for exports

```python
# Query API for exports
response = requests.post(
    f"https://us.posthog.com/api/projects/{project_id}/query/",
    headers={"Authorization": f"Bearer {api_key}"},
    json={
        "query": {
            "kind": "HogQLQuery",
            "query": "SELECT * FROM events WHERE timestamp > now() - interval 7 day LIMIT 10000"
        }
    }
)
```

### API Key Security Best Practices

1. **Never commit API keys** to version control
2. **Use environment variables** for key storage
3. **Rotate keys** if you suspect exposure
4. **Use minimal scopes** for personal API keys
5. **Use project API keys** for capture-only operations

```python
import os

# Good practice
POSTHOG_API_KEY = os.environ.get("POSTHOG_API_KEY")

# Never do this
# POSTHOG_API_KEY = "phx_actual_key_here"
```

---

## 8. Bulk Cohort Member Retrieval

When working with large cohorts (1000+ members), efficient pagination and memory management become critical. This section covers optimal strategies for retrieving all members from large cohorts.

### Optimal Pagination Strategy

The PostHog Persons API uses offset-based pagination by default. For large cohorts, follow the `next` URL pattern rather than manually calculating offsets:

```python
import requests
from typing import Generator, Dict, Any

def get_cohort_members_paginated(
    api_key: str,
    project_id: str,
    cohort_id: int,
    batch_size: int = 100
) -> Generator[Dict[str, Any], None, None]:
    """
    Retrieve all members of a cohort using pagination.
    Yields individual person records.
    """
    base_url = f"https://us.posthog.com/api/projects/{project_id}/cohorts/{cohort_id}/persons/"
    headers = {"Authorization": f"Bearer {api_key}"}

    url = base_url
    params = {"limit": batch_size}

    while url:
        response = requests.get(url, headers=headers, params=params if url == base_url else None)
        response.raise_for_status()

        data = response.json()

        for person in data.get("results", []):
            yield person

        # Use the next URL directly (includes proper pagination params)
        url = data.get("next")
```

### Async Iterator Pattern for Large Cohorts

For production use cases, an async iterator provides better performance and allows for concurrent processing:

```python
import asyncio
import aiohttp
from typing import AsyncGenerator, Dict, Any, List

class PostHogCohortFetcher:
    """Async iterator for fetching large cohort members efficiently."""

    def __init__(
        self,
        api_key: str,
        project_id: str,
        base_url: str = "https://us.posthog.com"
    ):
        self.api_key = api_key
        self.project_id = project_id
        self.base_url = base_url
        self.headers = {"Authorization": f"Bearer {api_key}"}

    async def get_cohort_members(
        self,
        cohort_id: int,
        batch_size: int = 100
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Async generator that yields person records from a cohort.

        Args:
            cohort_id: The ID of the cohort to fetch members from
            batch_size: Number of records per API request (max 100)

        Yields:
            Individual person dictionaries
        """
        url = f"{self.base_url}/api/projects/{self.project_id}/cohorts/{cohort_id}/persons/"
        params = {"limit": min(batch_size, 100)}

        async with aiohttp.ClientSession(headers=self.headers) as session:
            while url:
                async with session.get(url, params=params if "?" not in url else None) as response:
                    response.raise_for_status()
                    data = await response.json()

                    for person in data.get("results", []):
                        yield person

                    url = data.get("next")

                    # Small delay to respect rate limits
                    await asyncio.sleep(0.1)

    async def get_all_members_batched(
        self,
        cohort_id: int,
        batch_size: int = 100
    ) -> List[Dict[str, Any]]:
        """
        Fetch all cohort members and return as a list.
        Use with caution for very large cohorts - prefer the async generator.
        """
        members = []
        async for member in self.get_cohort_members(cohort_id, batch_size):
            members.append(member)
        return members

# Usage example
async def process_large_cohort(cohort_id: int):
    fetcher = PostHogCohortFetcher(
        api_key="your_api_key",
        project_id="your_project_id"
    )

    processed_count = 0
    async for member in fetcher.get_cohort_members(cohort_id):
        # Process each member individually
        await process_member(member)
        processed_count += 1

        if processed_count % 1000 == 0:
            print(f"Processed {processed_count} members...")

    print(f"Total processed: {processed_count}")
```

### Batch Size and Rate Limiting Considerations

| Consideration | Recommendation |
|---------------|----------------|
| Batch size | Use 100 (API default) for fewer requests |
| Rate limit | 240 requests/min, 1200/hour for analytics endpoints |
| Delay between requests | 100-250ms recommended for sustained fetching |
| Concurrent requests | Avoid - use sequential pagination |

**Rate Limit Handling:**

```python
import asyncio
import aiohttp
from typing import AsyncGenerator, Dict, Any

async def get_cohort_members_with_retry(
    session: aiohttp.ClientSession,
    url: str,
    max_retries: int = 3
) -> Dict[str, Any]:
    """Fetch with exponential backoff on rate limit."""
    for attempt in range(max_retries):
        async with session.get(url) as response:
            if response.status == 429:
                # Rate limited - wait and retry
                retry_after = int(response.headers.get("Retry-After", 60))
                print(f"Rate limited. Waiting {retry_after}s...")
                await asyncio.sleep(retry_after)
                continue

            response.raise_for_status()
            return await response.json()

    raise Exception(f"Failed after {max_retries} retries")
```

### Memory-Efficient Streaming for Very Large Cohorts

For cohorts with 10,000+ members, avoid loading all data into memory. Instead, use a streaming approach that processes and optionally persists data in chunks:

```python
import asyncio
import aiohttp
import json
from typing import AsyncGenerator, Dict, Any, Callable, Optional
from pathlib import Path

class StreamingCohortProcessor:
    """
    Memory-efficient processor for very large cohorts.
    Streams data directly to disk or processes in chunks.
    """

    def __init__(
        self,
        api_key: str,
        project_id: str,
        base_url: str = "https://us.posthog.com"
    ):
        self.api_key = api_key
        self.project_id = project_id
        self.base_url = base_url
        self.headers = {"Authorization": f"Bearer {api_key}"}

    async def stream_to_file(
        self,
        cohort_id: int,
        output_path: Path,
        batch_size: int = 100
    ) -> int:
        """
        Stream cohort members directly to a JSONL file.
        Returns the total count of members written.
        """
        url = f"{self.base_url}/api/projects/{self.project_id}/cohorts/{cohort_id}/persons/"
        params = {"limit": batch_size}
        count = 0

        async with aiohttp.ClientSession(headers=self.headers) as session:
            with open(output_path, "w") as f:
                while url:
                    async with session.get(url, params=params if "?" not in url else None) as response:
                        response.raise_for_status()
                        data = await response.json()

                        for person in data.get("results", []):
                            f.write(json.dumps(person) + "\n")
                            count += 1

                        url = data.get("next")
                        await asyncio.sleep(0.1)

        return count

    async def process_in_chunks(
        self,
        cohort_id: int,
        chunk_processor: Callable[[list], Any],
        chunk_size: int = 500,
        batch_size: int = 100
    ) -> int:
        """
        Process cohort members in memory-efficient chunks.

        Args:
            cohort_id: The cohort to process
            chunk_processor: Async function called with each chunk of members
            chunk_size: Number of members per chunk (for processing)
            batch_size: Number of members per API request

        Returns:
            Total count of processed members
        """
        url = f"{self.base_url}/api/projects/{self.project_id}/cohorts/{cohort_id}/persons/"
        params = {"limit": batch_size}

        chunk = []
        total_count = 0

        async with aiohttp.ClientSession(headers=self.headers) as session:
            while url:
                async with session.get(url, params=params if "?" not in url else None) as response:
                    response.raise_for_status()
                    data = await response.json()

                    for person in data.get("results", []):
                        chunk.append(person)

                        if len(chunk) >= chunk_size:
                            await chunk_processor(chunk)
                            total_count += len(chunk)
                            chunk = []  # Clear chunk from memory

                    url = data.get("next")
                    await asyncio.sleep(0.1)

            # Process remaining items
            if chunk:
                await chunk_processor(chunk)
                total_count += len(chunk)

        return total_count

# Usage examples
async def main():
    processor = StreamingCohortProcessor(
        api_key="your_api_key",
        project_id="your_project_id"
    )

    # Example 1: Stream to file
    count = await processor.stream_to_file(
        cohort_id=123,
        output_path=Path("cohort_members.jsonl")
    )
    print(f"Wrote {count} members to file")

    # Example 2: Process in chunks (e.g., batch insert to database)
    async def insert_to_database(members: list):
        # Your database batch insert logic
        print(f"Inserting {len(members)} members to database...")
        await asyncio.sleep(0.1)  # Simulated DB operation

    count = await processor.process_in_chunks(
        cohort_id=123,
        chunk_processor=insert_to_database,
        chunk_size=500
    )
    print(f"Processed {count} total members")
```

### Best Practices Summary

1. **Use the `next` URL** - Don't manually calculate offsets; follow the pagination links
2. **Prefer async generators** - For large cohorts, stream data rather than collecting all at once
3. **Respect rate limits** - Add small delays (100-250ms) between requests
4. **Handle 429 responses** - Implement exponential backoff for rate limit errors
5. **Process incrementally** - For very large cohorts, process/persist data in chunks
6. **Monitor memory usage** - Avoid collecting all members in a list for 10k+ cohorts
7. **Use JSONL for exports** - Line-delimited JSON allows streaming reads/writes

---

## Quick Reference

### Common Endpoints

| Action | Method | Endpoint |
|--------|--------|----------|
| Capture event | POST | `/i/v0/e/` |
| Batch capture | POST | `/batch/` |
| List cohorts | GET | `/api/projects/:id/cohorts/` |
| Get cohort | GET | `/api/projects/:id/cohorts/:cohort_id/` |
| Get cohort members | GET | `/api/projects/:id/cohorts/:cohort_id/persons/` |
| List persons | GET | `/api/projects/:id/persons/` |
| Get person | GET | `/api/projects/:id/persons/:id/` |
| Delete persons | POST | `/api/projects/:id/persons/bulk_delete/` |

### Response Codes

| Code | Meaning |
|------|---------|
| 200 | Success (for capture: received, not guaranteed ingested) |
| 400 | Bad request (invalid project ID or malformed data) |
| 401 | Unauthorized (invalid API key) |
| 403 | Forbidden (missing scope) |
| 404 | Not found (wrong project ID or deleted resource) |
| 429 | Rate limited |
| 502/503 | Transient server error (safe to retry with backoff) |

---

---

## 9. Cohort Count API

### Getting Member Count Without Fetching All Members

The **Get Cohort Details** endpoint (`GET /api/projects/:project_id/cohorts/:cohort_id/`) returns a `count` field representing the number of members in the cohort:

```json
{
  "id": 123,
  "name": "Active Users",
  "count": 5000,
  "is_static": false,
  "is_calculating": false,
  "last_calculation": "2024-01-15T08:00:00Z",
  "errors_calculating": 0,
  "last_error_message": null,
  "created_at": "2024-01-15T10:30:00Z"
}
```

This `count` is available without fetching any member data, making it efficient for displaying cohort sizes in the UI (e.g., the CohortPicker component).

**Calculation status fields:**

| Field | Type | Description |
|-------|------|-------------|
| `is_calculating` | boolean | Whether the cohort is currently being recalculated |
| `last_calculation` | string (ISO 8601) | Timestamp of the last completed calculation |
| `errors_calculating` | integer | Number of consecutive calculation errors |
| `last_error_message` | string \| null | Most recent calculation error message, if any |

**Caveats:**
- For dynamic cohorts, the `count` may be slightly stale (PostHog recalculates approximately every 24 hours)
- The `count` field is on the cohort object itself — no separate "count" endpoint exists
- For the exact live count, you'd need to paginate through all members (which is expensive)
- Check `is_calculating` to determine if a recalculation is in progress

**HogCaster approach:** Use the `count` field from `GET /api/projects/:id/cohorts/:id/` for display purposes. The actual recipient count (after filtering unsubscribed) is calculated during the send flow when all members are fetched.

---

## 10. Recommended Scopes for HogCaster

### Minimum Required Scopes

When creating a PostHog Personal API Key for HogCaster, the following scopes are required:

| Scope | Required For | HogCaster Operations |
|-------|-------------|---------------------|
| `cohort:read` | Listing cohorts, getting cohort details and member counts | CohortPicker, cohort validation during broadcast creation |
| `person:read` | Fetching cohort members with their properties | Getting email addresses and person properties for email rendering |

### Capture API Authentication

The PostHog Capture API (`/i/v0/e/` and `/batch/`) uses the **Project API Key** (not the Personal API Key). This is a separate, write-only key:

| Key Type | Used For | Storage in HogCaster |
|----------|----------|---------------------|
| Personal API Key | Reading cohorts, persons | Supabase Vault (entered via /setup) |
| Project API Key | Capturing events (email_sent, email_delivered, etc.) | Supabase Vault (entered via /setup) |

**Both keys must be provided** during PostHog connection setup. The setup flow should validate the Personal API Key by calling `GET /api/projects/:id/cohorts?limit=1`.

---

## 11. TypeScript/Bun Bulk Cohort Member Fetching

The Python async patterns from Section 8 translated to TypeScript for use in HogCaster's Bun runtime:

### Paginated Fetch with Async Generator

```typescript
async function* getCohortMembers(
  apiKey: string,
  projectId: string,
  cohortId: number,
  host: string = 'https://us.posthog.com',
  batchSize: number = 100
): AsyncGenerator<CohortMember[]> {
  let url: string | null =
    `${host}/api/projects/${projectId}/cohorts/${cohortId}/persons/?limit=${batchSize}`;

  while (url) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (response.status === 429) {
      const retryAfter = parseInt(response.headers.get('Retry-After') ?? '60');
      await Bun.sleep(retryAfter * 1000);
      continue; // Retry same URL
    }

    if (!response.ok) {
      throw new Error(`PostHog API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const members: CohortMember[] = data.results.map((person: any) => ({
      distinctId: person.distinct_ids[0],
      properties: person.properties,
    }));

    yield members;

    url = data.next; // null when no more pages
    if (url) await Bun.sleep(100); // Rate limit courtesy delay
  }
}

// Usage in Inngest step:
const allMembers: CohortMember[] = [];
for await (const batch of getCohortMembers(apiKey, projectId, cohortId, host)) {
  allMembers.push(...batch);
}
```

### Interface

```typescript
interface CohortMember {
  distinctId: string;
  properties: Record<string, unknown>;
}
```

**Bun-specific notes:**
- `Bun.sleep()` is available as a convenient alternative to `new Promise(resolve => setTimeout(resolve, ms))`
- Bun's `fetch()` is native and performant — no additional HTTP client library needed
- For very large cohorts (10K+), consider streaming results to avoid holding all members in memory during the `step.run()` call. However, Inngest step return values are serialized, so the full array must fit in memory at the step boundary.

---

## 12. Person Property Fetch Strategy

### Properties in Cohort Member Endpoint

The cohort members endpoint (`GET /api/projects/:id/cohorts/:id/persons/`) returns **all person properties** for each member in the `properties` field. No separate lookup is needed:

```json
{
  "results": [
    {
      "distinct_ids": ["user@example.com"],
      "properties": {
        "email": "user@example.com",
        "first_name": "Jane",
        "last_name": "Doe",
        "$os": "Mac OS X",
        "$browser": "Chrome",
        "plan": "pro",
        "company": "Acme Corp"
      }
    }
  ]
}
```

**Key facts:**
- All set properties (both system `$` properties and custom properties) are included
- No additional API call is needed to get person properties
- Properties are returned as a flat `Record<string, unknown>` object
- The `email` property is a custom property (set via `$set` or `$identify`) — it is **not** guaranteed to exist on every person. HogCaster must handle missing `email` gracefully (skip the recipient)

### Property Resolution for Email Templates

When rendering email templates, HogCaster maps PostHog person properties to template variables:

| Template Variable | Property Path | Fallback |
|-------------------|--------------|----------|
| `{{email}}` | `properties.email` | (required — skip recipient if missing) |
| `{{firstName}}` | `properties.first_name` | Empty string |
| `{{lastName}}` | `properties.last_name` | Empty string |
| `{{name}}` | `properties.name` | Empty string |
| `{{properties.X}}` | `properties.X` (any key) | Empty string |

---

## 13. Error Handling Strategies

When integrating with the PostHog API, robust error handling is essential for reliability. This section covers the key error scenarios and recommended handling patterns.

### 429 - Rate Limited

Rate limits apply to the **entire team**, not individual API keys. If any user in your organization exhausts the rate limit, all authenticated requests will be throttled.

**Handling strategy:**

1. Read the `Retry-After` response header (value in seconds)
2. Wait for the specified duration before retrying
3. If `Retry-After` is not present, fall back to exponential backoff starting at 1 second
4. Cap maximum backoff at 60 seconds

```typescript
async function fetchWithRateLimit(
  url: string,
  headers: Record<string, string>,
  maxRetries: number = 5
): Promise<Response> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const response = await fetch(url, { headers });

    if (response.status === 429) {
      const retryAfter = parseInt(response.headers.get('Retry-After') ?? '0');
      const backoff = retryAfter > 0
        ? retryAfter * 1000
        : Math.min(1000 * Math.pow(2, attempt), 60000);

      console.warn(`Rate limited. Retrying in ${backoff}ms (attempt ${attempt + 1}/${maxRetries})`);
      await Bun.sleep(backoff);
      continue;
    }

    return response;
  }

  throw new Error('Max retries exceeded due to rate limiting');
}
```

**Important:** Because rate limits are team-wide (e.g., 240 requests/min for analytics endpoints), a separate dashboard user making queries can consume budget that HogCaster needs. Build in headroom and avoid bursting requests.

### 502/503 - Server Errors

These are transient errors indicating PostHog infrastructure issues. They are not caused by your request and are safe to retry.

**Handling strategy:**

1. Retry with exponential backoff (1s, 2s, 4s, 8s)
2. Maximum 3-4 retries for transient errors
3. Consider implementing a circuit breaker pattern for sustained failures

```typescript
async function fetchWithRetry(
  url: string,
  headers: Record<string, string>,
  maxRetries: number = 4
): Promise<Response> {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const response = await fetch(url, { headers });

      if (response.status === 429) {
        const retryAfter = parseInt(response.headers.get('Retry-After') ?? '0');
        const backoff = retryAfter > 0
          ? retryAfter * 1000
          : Math.min(1000 * Math.pow(2, attempt), 60000);
        await Bun.sleep(backoff);
        continue;
      }

      if (response.status === 502 || response.status === 503) {
        const backoff = Math.min(1000 * Math.pow(2, attempt), 16000);
        console.warn(`Server error ${response.status}. Retrying in ${backoff}ms...`);
        await Bun.sleep(backoff);
        continue;
      }

      return response;
    } catch (error) {
      // Network error (e.g., DNS failure, connection refused)
      if (attempt === maxRetries - 1) throw error;
      const backoff = Math.min(1000 * Math.pow(2, attempt), 16000);
      await Bun.sleep(backoff);
    }
  }

  throw new Error('Max retries exceeded');
}
```

**Circuit breaker pattern:** If PostHog returns 5+ consecutive 502/503 errors, stop making requests for a cooldown period (e.g., 60 seconds) before resuming. This prevents overwhelming a degraded service and avoids wasting Inngest step execution time.

### Cohort Deleted Mid-Fetch

When paginating through cohort members, the cohort may be deleted by another user between page requests. The next pagination request will return a **404 Not Found**.

**Handling strategy:**

1. Catch 404 errors during pagination
2. Treat it as a graceful termination -- the members fetched so far are still valid
3. Log the event and return the partial result set
4. In the broadcast flow, abort the send if the cohort disappears before any emails are sent

```typescript
async function* getCohortMembersSafe(
  apiKey: string,
  projectId: string,
  cohortId: number,
  host: string = 'https://us.posthog.com'
): AsyncGenerator<CohortMember[]> {
  let url: string | null =
    `${host}/api/projects/${projectId}/cohorts/${cohortId}/persons/?limit=100`;

  while (url) {
    const response = await fetchWithRetry(url, {
      Authorization: `Bearer ${apiKey}`,
    });

    if (response.status === 404) {
      console.warn(`Cohort ${cohortId} was deleted during pagination. Stopping fetch.`);
      return; // Gracefully stop the generator
    }

    if (!response.ok) {
      throw new Error(`PostHog API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    yield data.results.map((person: any) => ({
      distinctId: person.distinct_ids[0],
      properties: person.properties,
    }));

    url = data.next;
    if (url) await Bun.sleep(100);
  }
}
```

### Network Timeouts

Set appropriate timeouts based on the type of request. List endpoints with small payloads should respond quickly, while large cohort fetches may take longer.

**Recommended timeouts:**

| Request Type | Timeout | Rationale |
|--------------|---------|-----------|
| List cohorts (`GET /cohorts/`) | 10 seconds | Small payload, fast query |
| Cohort details (`GET /cohorts/:id/`) | 10 seconds | Single object response |
| Cohort members page (`GET /cohorts/:id/persons/`) | 30 seconds | May involve large data joins |
| Capture events (`POST /batch/`) | 10 seconds | Fire-and-forget semantics |
| Scope validation calls | 10 seconds | Lightweight validation |

**Handling strategy:**

1. Set per-request timeouts using `AbortController`
2. Retry once on timeout (the server may have been slow but the request is idempotent)
3. Log timeouts for monitoring

```typescript
async function fetchWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    return response;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error(`Request timed out after ${timeoutMs}ms: ${url}`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

// Usage: cohort member fetch with 30s timeout
const response = await fetchWithTimeout(
  `${host}/api/projects/${projectId}/cohorts/${cohortId}/persons/?limit=100`,
  { Authorization: `Bearer ${apiKey}` },
  30000
);
```

---

## 14. Email Event Capture Examples

HogCaster captures email lifecycle events in PostHog to enable analytics on broadcast performance. All capture events use the **Project API Key** (not the Personal API Key) and the public capture endpoint.

**Important:** The Project API Key (starting with `phc_`) is write-only and safe to use for event capture. It cannot read any data.

### Single Event Capture Examples

#### email_sent

Captured when an email is successfully handed off to the email provider (e.g., SES):

```typescript
await fetch('https://us.i.posthog.com/i/v0/e/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.POSTHOG_PROJECT_API_KEY, // phc_... key
    event: 'email_sent',
    distinct_id: 'user@example.com',
    properties: {
      broadcastId: 'bc_abc123',
      cohortId: 456,
      email: 'u***@example.com', // Redacted for privacy in analytics
      subject: 'Welcome to our newsletter',
    },
    timestamp: new Date().toISOString(),
  }),
});
```

#### email_delivered

Captured when the email provider confirms delivery to the recipient's mail server:

```typescript
await fetch('https://us.i.posthog.com/i/v0/e/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.POSTHOG_PROJECT_API_KEY,
    event: 'email_delivered',
    distinct_id: 'user@example.com',
    properties: {
      broadcastId: 'bc_abc123',
      cohortId: 456,
      email: 'u***@example.com',
    },
    timestamp: new Date().toISOString(),
  }),
});
```

#### email_opened

Captured when the tracking pixel is loaded (note: not 100% reliable due to email client privacy features):

```typescript
await fetch('https://us.i.posthog.com/i/v0/e/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.POSTHOG_PROJECT_API_KEY,
    event: 'email_opened',
    distinct_id: 'user@example.com',
    properties: {
      broadcastId: 'bc_abc123',
      cohortId: 456,
      email: 'u***@example.com',
    },
    timestamp: new Date().toISOString(),
  }),
});
```

#### email_bounced

Captured when the email provider reports a bounce:

```typescript
await fetch('https://us.i.posthog.com/i/v0/e/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.POSTHOG_PROJECT_API_KEY,
    event: 'email_bounced',
    distinct_id: 'user@example.com',
    properties: {
      broadcastId: 'bc_abc123',
      cohortId: 456,
      email: 'u***@example.com',
      bounceType: 'permanent', // 'permanent' or 'transient'
      bounceReason: 'Mailbox does not exist',
    },
    timestamp: new Date().toISOString(),
  }),
});
```

#### email_unsubscribed

Captured when a recipient clicks the unsubscribe link:

```typescript
await fetch('https://us.i.posthog.com/i/v0/e/', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    api_key: process.env.POSTHOG_PROJECT_API_KEY,
    event: 'email_unsubscribed',
    distinct_id: 'user@example.com',
    properties: {
      broadcastId: 'bc_abc123',
      cohortId: 456,
      email: 'u***@example.com',
    },
    timestamp: new Date().toISOString(),
  }),
});
```

### Batch Capture of Multiple Email Events

After sending a broadcast, capture all email_sent events in a single batch request. This is more efficient than individual capture calls:

```typescript
interface EmailEvent {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
}

async function captureEmailEventsBatch(
  events: EmailEvent[],
  projectApiKey: string,
  host: string = 'https://us.i.posthog.com'
): Promise<void> {
  const BATCH_SIZE = 500; // Stay well under 20MB limit

  for (let i = 0; i < events.length; i += BATCH_SIZE) {
    const batch = events.slice(i, i + BATCH_SIZE).map((e) => ({
      event: e.event,
      properties: {
        distinct_id: e.distinctId,
        ...e.properties,
      },
      timestamp: new Date().toISOString(),
    }));

    const response = await fetch(`${host}/batch/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: projectApiKey,
        batch,
      }),
    });

    if (!response.ok) {
      console.error(`Batch capture failed: ${response.status} ${response.statusText}`);
    }

    // Small delay between batches
    if (i + BATCH_SIZE < events.length) {
      await Bun.sleep(100);
    }
  }
}

// Usage after broadcast send:
const emailEvents: EmailEvent[] = sentEmails.map((result) => ({
  distinctId: result.distinctId,
  event: 'email_sent',
  properties: {
    broadcastId: broadcast.id,
    cohortId: broadcast.cohortId,
    email: redactEmail(result.email),
    subject: broadcast.subject,
  },
}));

await captureEmailEventsBatch(emailEvents, process.env.POSTHOG_PROJECT_API_KEY!);
```

**Notes:**
- Use the **Project API Key** (`phc_...`) for all capture calls, not the Personal API Key
- The public capture endpoint (`/i/v0/e/` and `/batch/`) has **no rate limit**
- Person properties have a **512KB size limit** per person record — updates exceeding this are rejected
- A `200 OK` response means PostHog received the payload, but does not guarantee ingestion. Events are silently dropped when: the event name is missing, the `distinct_id` is missing, or the `distinct_id` is empty
- Redact email addresses in event properties for privacy (e.g., `u***@example.com`)
- Batch capture requests must stay under 20MB total body size

---

## 15. Scope Validation on Connection Setup

When a user enters their PostHog Personal API Key during the `/setup` flow, validate that the key has the required scopes (`cohort:read` and `person:read`) before saving it. This provides immediate feedback rather than failing later during broadcast operations.

### Validation Approach

Test each required scope by making a minimal API call to an endpoint that requires that scope. If the call returns `403 Forbidden`, the key is missing that scope.

| Scope to Validate | Test Endpoint | Expected Success |
|-------------------|---------------|-----------------|
| `cohort:read` | `GET /api/projects/:id/cohorts/?limit=1` | 200 OK |
| `person:read` | `GET /api/projects/:id/persons/?limit=1` | 200 OK |

### TypeScript Validation Code

```typescript
interface ScopeValidationResult {
  valid: boolean;
  errors: string[];
}

async function validatePostHogScopes(
  apiKey: string,
  projectId: string,
  host: string = 'https://us.posthog.com'
): Promise<ScopeValidationResult> {
  const headers = { Authorization: `Bearer ${apiKey}` };
  const errors: string[] = [];

  // Validate cohort:read scope
  try {
    const cohortResponse = await fetch(
      `${host}/api/projects/${projectId}/cohorts/?limit=1`,
      { headers }
    );

    if (cohortResponse.status === 401) {
      return {
        valid: false,
        errors: ['Invalid API key. Please check your Personal API Key and try again.'],
      };
    }

    if (cohortResponse.status === 403) {
      errors.push(
        'Missing "cohort:read" scope. Go to PostHog > Account Settings > Personal API Keys and add the cohort:read permission.'
      );
    }
  } catch (error) {
    return {
      valid: false,
      errors: [`Unable to connect to PostHog at ${host}. Please check the host URL.`],
    };
  }

  // Validate person:read scope
  try {
    const personResponse = await fetch(
      `${host}/api/projects/${projectId}/persons/?limit=1`,
      { headers }
    );

    if (personResponse.status === 403) {
      errors.push(
        'Missing "person:read" scope. Go to PostHog > Account Settings > Personal API Keys and add the person:read permission.'
      );
    }
  } catch (error) {
    errors.push(`Failed to validate person:read scope: ${error}`);
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

// Usage in /setup API route:
const validation = await validatePostHogScopes(
  personalApiKey,
  projectId,
  posthogHost
);

if (!validation.valid) {
  return Response.json(
    {
      error: 'PostHog API key validation failed',
      details: validation.errors,
    },
    { status: 400 }
  );
}

// Key is valid with required scopes -- save to Supabase Vault
```

### Validation Flow

1. User enters Personal API Key, Project ID, and PostHog host in `/setup`
2. Server calls `validatePostHogScopes()` before saving anything
3. If validation fails, return specific error messages telling the user which scopes are missing and how to fix it
4. If validation passes, store the key in Supabase Vault
5. The `401` check on the first call catches completely invalid keys early, avoiding unnecessary follow-up requests

### Edge Cases

- **Expired or revoked key**: Returns `401` on the first validation call. The error message should prompt the user to generate a new key.
- **Wrong project ID**: Returns `404`. Detect this and suggest the user verify their Project ID in PostHog project settings.
- **Self-hosted PostHog**: The host URL may differ. Validate connectivity before testing scopes by catching network errors.
- **Key with extra scopes**: No problem. Extra scopes do not affect HogCaster functionality. Only the minimum required scopes are validated.

---

## Sources

- [PostHog API Overview](https://posthog.com/docs/api)
- [Cohorts API Reference](https://posthog.com/docs/api/cohorts)
- [Persons API Reference](https://posthog.com/docs/api/persons)
- [Capture and Batch API](https://posthog.com/docs/api/capture)
- [Using the PostHog API to capture events](https://posthog.com/tutorials/api-capture-events)
- [How to use the PostHog API to get insights and persons](https://posthog.com/tutorials/api-get-insights-persons)
- [Cohorts Documentation](https://posthog.com/docs/data/cohorts)
- [Person Properties Documentation](https://posthog.com/docs/product-analytics/person-properties)

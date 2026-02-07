# Result Type

## Overview

The `Result<T, E>` type is used across all HogCaster module interfaces for explicit error handling. Public interfaces return `Result` instead of throwing exceptions for expected errors.

Implemented in `src/lib/result.ts`.

## Type Definition

```typescript
type Result<T, E> =
  | { ok: true; value: T }
  | { ok: false; error: E };
```

## Helper Constructors

```typescript
function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
```

## Type Guards

```typescript
function isOk<T, E>(result: Result<T, E>): result is { ok: true; value: T } {
  return result.ok === true;
}

function isErr<T, E>(result: Result<T, E>): result is { ok: false; error: E } {
  return result.ok === false;
}
```

## Usage

```typescript
import { ok, err, type Result } from '@/lib/result';

// Returning success
function divide(a: number, b: number): Result<number, string> {
  if (b === 0) return err('Division by zero');
  return ok(a / b);
}

// Consuming results
const result = divide(10, 2);
if (result.ok) {
  console.log(result.value); // 5
} else {
  console.error(result.error);
}
```

## Composition Utilities

### `map()` — Transform success value

```typescript
function map<T, U, E>(result: Result<T, E>, fn: (value: T) => U): Result<U, E> {
  if (result.ok) return ok(fn(result.value));
  return result;
}
```

### `flatMap()` — Chain operations that return Results

```typescript
function flatMap<T, U, E>(result: Result<T, E>, fn: (value: T) => Result<U, E>): Result<U, E> {
  if (result.ok) return fn(result.value);
  return result;
}
```

### `mapError()` — Transform error value

```typescript
function mapError<T, E, F>(result: Result<T, E>, fn: (error: E) => F): Result<T, F> {
  if (!result.ok) return err(fn(result.error));
  return result;
}
```

### `all()` — Combine multiple Results

```typescript
function all<T, E>(results: Result<T, E>[]): Result<T[], E> {
  const values: T[] = [];
  for (const result of results) {
    if (!result.ok) return result;
    values.push(result.value);
  }
  return ok(values);
}
```

### HTTP Status Code Mapping

Map error types to HTTP status codes using a convention per error type:

```typescript
function errorToStatusCode(error: { code: string }): number {
  const STATUS_MAP: Record<string, number> = {
    // Auth errors
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,

    // Resource errors
    NOT_FOUND: 404,
    CONFLICT: 409,

    // Validation errors
    VALIDATION_ERROR: 422,
    INVALID_PAYLOAD: 400,
    INVALID_TEMPLATE: 400,
    INVALID_STATE: 409,

    // External service errors
    RATE_LIMITED: 429,
    NETWORK_ERROR: 502,

    // Internal errors
    DATABASE_ERROR: 500,
    UNKNOWN: 500,
  };

  return STATUS_MAP[error.code] ?? 500;
}
```

### Error Context Standard

All error objects should include context for debugging:

```typescript
interface ErrorContext {
  timestamp: string;     // ISO 8601
  operation: string;     // e.g., 'broadcast.send', 'webhook.process'
  requestId?: string;    // From request header or generated
}

// Example usage in module error handling
function enrichError<E extends { code: string; message: string }>(
  error: E,
  context: ErrorContext
): E & ErrorContext {
  return { ...error, ...context };
}
```

## Async Result Patterns

Most module interfaces are async. These utilities bridge `Promise`-based APIs into the `Result` type.

### `fromPromise()` — Wrap a Promise into a Result

```typescript
async function fromPromise<T, E>(
  promise: Promise<T>,
  mapError: (error: unknown) => E
): Promise<Result<T, E>> {
  try {
    const value = await promise;
    return ok(value);
  } catch (error) {
    return err(mapError(error));
  }
}
```

### `fromAsync()` — Wrap an async function into a Result

```typescript
async function fromAsync<T, E>(
  fn: () => Promise<T>,
  mapError: (error: unknown) => E
): Promise<Result<T, E>> {
  return fromPromise(fn(), mapError);
}
```

### Usage

```typescript
// Wrapping a fetch call
const result = await fromPromise(
  fetch('https://api.posthog.com/...').then(r => r.json()),
  (error) => ({ code: 'NETWORK_ERROR' as const, message: String(error) })
);

// Wrapping an async function
const result = await fromAsync(
  () => db.broadcasts.get(id),
  (error) => ({ code: 'DATABASE_ERROR' as const, message: String(error) })
);
```

## Unwrap Utilities

Helpers for extracting values from Results when you want to short-circuit on error.

### `getOrElse()` — Provide a default value on error

```typescript
function getOrElse<T, E>(result: Result<T, E>, defaultValue: T): T {
  return result.ok ? result.value : defaultValue;
}
```

### `getOrThrow()` — Throw the error if not ok

```typescript
function getOrThrow<T, E>(result: Result<T, E>): T {
  if (result.ok) return result.value;
  throw result.error;
}
```

### `expect()` — Throw with a custom message if not ok

```typescript
function expect<T, E>(result: Result<T, E>, message: string): T {
  if (result.ok) return result.value;
  throw new Error(`${message}: ${JSON.stringify(result.error)}`);
}
```

## Standard Error Shape

All module error types **must** implement this base shape:

```typescript
interface ModuleError {
  code: string;                          // Machine-readable error code (e.g., 'NOT_FOUND')
  message: string;                       // Human-readable error description
  context?: Record<string, unknown>;     // Optional debugging context
}
```

This enables generic error handling in the API layer (e.g., `errorToStatusCode()` works on any module error) and consistent logging.

### Cross-Module Error Composition

When one module wraps an error from a dependency, preserve the original error in the `context` field:

```typescript
// PostHog client returns an error
const cohortResult = await posthog.getCohortMembers(cohortId);
if (!cohortResult.ok) {
  return err({
    code: 'COHORT_NOT_FOUND',
    message: `Failed to fetch cohort ${cohortId}`,
    context: {
      originalError: cohortResult.error,
      cohortId,
    },
  });
}
```

This preserves the full error chain for debugging without exposing internal details to API consumers.

## Test Utilities

Helpers for asserting Results in tests:

```typescript
// Assert that a Result is Ok and return the value
function assertOk<T, E>(result: Result<T, E>): T {
  if (!result.ok) {
    throw new Error(`Expected Ok, got Err: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

// Assert that a Result is Err and return the error
function assertErr<T, E>(result: Result<T, E>): E {
  if (result.ok) {
    throw new Error(`Expected Err, got Ok: ${JSON.stringify(result.value)}`);
  }
  return result.error;
}
```

### Usage in Tests

```typescript
it('creates a broadcast', async () => {
  const result = await manager.create(validInput);
  const broadcast = assertOk(result);
  expect(broadcast.status).toBe('draft');
});

it('rejects invalid cohort', async () => {
  const result = await manager.create({ ...validInput, cohortId: 'invalid' });
  const error = assertErr(result);
  expect(error.code).toBe('COHORT_NOT_FOUND');
});
```

## Conventions

- **Expected errors** (validation, not found, permission denied) use `Result`
- **Unexpected errors** (programming bugs, infrastructure failures) throw exceptions
- All module public interfaces return `Result<T, E>` where `E` is the module's error type
- All module error types must implement `{ code: string; message: string; context?: Record<string, unknown> }`
- See individual module specs for their specific error types

## See Also

- [Repo Structure](../repo-structure.md) — `src/lib/result.ts` file location
- [Broadcast Manager Spec](../modules/broadcast-manager.md) — `Result<Broadcast, BroadcastError>`
- [Resend Client Spec](../modules/resend-client.md) — `Result<SendEmailResponse, ResendError>`
- [PostHog Client Spec](../modules/posthog-client.md) — `Result<Cohort[], PostHogError>`
- [Email Renderer Spec](../modules/email-renderer.md) — `Result<RenderResult, RenderError>`
- [Event Forwarder Spec](../modules/event-forwarder.md) — `Result<TransformResult, TransformError>`

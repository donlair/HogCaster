# Email Renderer Spec

## Overview

The email renderer module handles two core responsibilities:
1. **Markdown → HTML conversion** using the `marked` library (as specified in the README)
2. **Template variable substitution** for personalizing emails with PostHog person properties

It is a **pure transformation** module with no external dependencies beyond `marked`.

## Public Interface

### Types

```typescript
// Template with variables like {{first_name}} or {{property.company}}
export type EmailTemplate = string;

// Variables to substitute
export interface TemplateVariables {
  [key: string]: string | number | boolean | undefined | TemplateVariables;
}

// Render options
export interface RenderOptions {
  // What to do when a variable is missing
  missingVariableStrategy: 'error' | 'empty' | 'preserve';
}

// Render result
export interface RenderResult {
  html: string;   // Markdown converted to HTML with variables substituted
  text: string;   // Plain text version with variables substituted (markdown stripped)
  missingVariables: string[]; // List of variables that weren't found
}
```

### Error Types

```typescript
export type RenderErrorCode =
  | 'MISSING_VARIABLE'    // Required variable not provided
  | 'INVALID_TEMPLATE'    // Malformed template syntax
  | 'MARKDOWN_ERROR';     // marked library error

export interface RenderError {
  code: RenderErrorCode;
  message: string;
  variableName?: string;
  position?: number;
}
```

### Functions

```typescript
// Convert markdown to HTML (using marked)
export function markdownToHtml(markdown: string): string;

// Substitute variables in a template string
export function renderTemplate(
  template: EmailTemplate,
  variables: TemplateVariables,
  options?: Partial<RenderOptions>
): Result<RenderResult, RenderError>;

// Full pipeline: markdown → HTML → variable substitution
export function renderEmail(
  bodyMarkdown: string,
  subject: string,
  variables: TemplateVariables,
  options?: Partial<RenderOptions> & {
    unsubscribeUrl?: string;  // Appended as footer link if provided
  }
): Result<{ html: string; text: string; subject: string; missingVariables: string[] }, RenderError>;

// Extract variable names from template (useful for validation/UI)
export function extractVariables(template: EmailTemplate): string[];

// Validate that all required variables are provided
export function validateVariables(
  template: EmailTemplate,
  variables: TemplateVariables
): Result<void, RenderError>;
```

## Markdown → HTML Pipeline

### Conversion with `marked`

The README specifies `marked` as the Markdown → HTML conversion library:

```typescript
import { marked } from 'marked';

// Configure marked for email-safe HTML
marked.setOptions({
  gfm: true,      // GitHub-Flavored Markdown
  breaks: true,   // Line breaks as <br>
});

// Security: Disable dangerous HTML tags that could be exploited
// Admin-authored markdown is trusted, but defense-in-depth:
// - <script> tags are stripped (email clients block these anyway)
// - <style> tags are stripped (email clients don't support <style> blocks)
// - Event handler attributes (onclick, onerror) are stripped
const renderer = new marked.Renderer();
// Override link rendering to add target="_blank" for email safety
renderer.link = (href, title, text) => {
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<a href="${escapeHtml(href)}"${titleAttr} target="_blank">${text}</a>`;
};
marked.use({ renderer });

export function markdownToHtml(markdown: string): string {
  return marked.parse(markdown);
}
```

### Pipeline Order

The rendering pipeline follows this order:

```
1. bodyMarkdown (source)
   ↓
2. markdownToHtml() → bodyHtml (HTML structure)
   ↓
3. renderTemplate(bodyHtml, variables) → personalized HTML
   ↓
4. Also: renderTemplate(bodyMarkdown, variables) → strip HTML → bodyText
```

Variables are substituted **after** Markdown conversion to avoid markdown syntax interfering with `{{variable}}` delimiters.

### Plain Text Generation

Generate a plain text version by rendering variables into the original markdown, then stripping markdown syntax:

```typescript
function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/#{1,6}\s/g, '')        // Remove heading markers
    .replace(/\*\*(.*?)\*\*/g, '$1') // Remove bold
    .replace(/\*(.*?)\*/g, '$1')     // Remove italic
    .replace(/\[(.*?)\]\(.*?\)/g, '$1') // Links → text only
    .replace(/!\[(.*?)\]\(.*?\)/g, '$1') // Images → alt text
    .replace(/`{1,3}(.*?)`{1,3}/g, '$1') // Remove code markers
    .trim();
}
```

## Variable Syntax

### Basic Variables

```
Hello {{first_name}}!
```

### Nested Properties (PostHog person properties)

```
Welcome to {{property.company}}!
Your plan: {{property.subscription_plan}}
```

### Default Values

```
Hello {{first_name | default: "there"}}!
```

**Parsing rules for default values:**

1. The `|` pipe separates the variable name from the default directive
2. `default:` keyword followed by a quoted string value
3. Quotes can be single or double: `default: "there"` or `default: 'there'`
4. Whitespace around `|` and `:` is trimmed
5. If the variable is `undefined`, `null`, or empty string `""`, the default value is used
6. Nested properties support defaults: `{{property.plan | default: "Free"}}`

```typescript
// Default value regex
const VARIABLE_REGEX = /\{\{\s*([\w.]+)(?:\s*\|\s*default:\s*["'](.+?)["'])?\s*\}\}/g;

function resolveVariable(
  path: string,
  variables: TemplateVariables,
  defaultValue?: string
): string {
  const value = getNestedProperty(variables, path);
  if (value === undefined || value === null || value === '') {
    return defaultValue ?? '';
  }
  return String(value);
}
```

## Usage Examples

### Full Email Rendering

```typescript
import { renderEmail } from '@/modules/email-renderer';

const result = renderEmail(
  '# Hello {{first_name}}!\n\nWelcome to **{{property.company}}**.',
  'Welcome, {{first_name}}!',
  {
    first_name: 'Alice',
    email: 'alice@example.com',
    property: { company: 'Acme Inc' },
  }
);

if (result.ok) {
  console.log(result.value.html);
  // <h1>Hello Alice!</h1>
  // <p>Welcome to <strong>Acme Inc</strong>.</p>

  console.log(result.value.text);
  // Hello Alice!
  // Welcome to Acme Inc.

  console.log(result.value.subject);
  // Welcome, Alice!
}
```

### Markdown to HTML Only

```typescript
import { markdownToHtml } from '@/modules/email-renderer';

const html = markdownToHtml('# Hello World\n\nThis is **bold**.');
// <h1>Hello World</h1>
// <p>This is <strong>bold</strong>.</p>
```

### Variable Substitution Only

```typescript
import { renderTemplate } from '@/modules/email-renderer';

const result = renderTemplate(
  'Hello {{first_name}} {{last_name}}!',
  { first_name: 'Bob' },
  { missingVariableStrategy: 'empty' }
);
// result.value.html: "Hello Bob !"
// result.value.missingVariables: ['last_name']
```

### Extracting Variables

```typescript
const template = 'Hello {{first_name}}, your company is {{property.company}}';
const vars = extractVariables(template);
// ['first_name', 'property.company']
```

## Preview Rendering

### Endpoint

```
POST /api/broadcasts/{id}/preview
```

**Request:**
```json
{
  "bodyMarkdown": "# Hello {{first_name}}!\n\nWelcome to **{{property.company}}**.",
  "subject": "Welcome, {{first_name}}!",
  "sampleVariables": {
    "first_name": "Jane",
    "email": "jane@example.com",
    "property": { "company": "Acme Corp" }
  }
}
```

**Response:** HTML fragment (the rendered email preview).

### Preview Behavior

- Uses `missingVariableStrategy: 'empty'` — missing variables render as empty strings rather than erroring, so the preview always renders
- Returns an HTML fragment suitable for HTMX swap into the preview panel
- Does not persist the preview — it is generated on-demand

### HTMX Integration

The compose page uses HTMX to request a live preview as the user types:

```html
<textarea
  name="bodyMarkdown"
  hx-post="/api/broadcasts/{{broadcastId}}/preview"
  hx-trigger="input changed delay:500ms"
  hx-target="#preview-panel"
  hx-swap="innerHTML"
></textarea>

<div id="preview-panel">
  <!-- Preview HTML is swapped in here -->
</div>
```

The `delay:500ms` trigger debounces preview requests so they only fire 500ms after the user stops typing.

## Implementation Notes

### Pure Functions

All functions are pure — no side effects, no external dependencies (except `marked`):
- Same inputs always produce same outputs
- Easy to test in isolation
- Can be called from any context

### HTML Safety

**Variables are HTML-escaped by default** when rendering into HTML templates. This prevents XSS and HTML injection from PostHog person properties.

```typescript
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
```

- Variables in `bodyHtml` are HTML-escaped
- Variables in `subject` are NOT HTML-escaped (subject is plain text)
- Variables in `bodyText` are NOT HTML-escaped

### Unsubscribe Link Injection

The renderer (via `wrapEmailHtml`'s `unsubscribeUrl` option) appends an unsubscribe link to every email. The unsubscribe URL uses the pre-created `broadcast_sends.id` as the token:

```html
<p style="font-size: 12px; color: #666;">
  <a href="https://${APP_URL}/unsubscribe/${sendId}">Unsubscribe</a>
</p>
```

The `sendId` is the pre-created `broadcast_sends.id` — these records are created with `status: 'pending'` in the send-broadcast orchestrator (before fan-out) so that stable IDs are available for unsubscribe URLs. See [Inngest Functions Spec](./inngest-functions.md) for the pre-creation step.

This is appended after Markdown → HTML conversion but before variable substitution.

### Inline CSS Strategy

Email clients do not support `<style>` blocks or external stylesheets. All CSS must be inline:

```typescript
// The rendered HTML uses inline styles exclusively
// No <style> blocks are generated by the markdown → HTML pipeline
// Base styles are applied via inline attributes:

const BASE_STYLES = {
  body: 'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1a1a1a; line-height: 1.6;',
  h1: 'font-size: 24px; font-weight: 600; margin-bottom: 16px;',
  h2: 'font-size: 20px; font-weight: 600; margin-bottom: 12px;',
  p: 'margin-bottom: 16px;',
  a: 'color: #2563eb;',
  blockquote: 'border-left: 3px solid #d1d5db; padding-left: 16px; color: #6b7280;',
};
```

The `markdownToHtml()` function wraps output in a container with base styles. Individual elements receive inline styles from `BASE_STYLES`. This ensures consistent rendering across email clients (Gmail, Outlook, Apple Mail).

### HTML Email Wrapper Template

The `wrapEmailHtml()` function wraps rendered email content in a complete HTML document skeleton optimized for email clients. This is called after Markdown → HTML conversion and variable substitution, before sending via Resend.

```typescript
function wrapEmailHtml(bodyHtml: string, options?: { unsubscribeUrl?: string }): string {
  const unsubscribeFooter = options?.unsubscribeUrl
    ? `<tr>
        <td style="padding: 32px 0 0 0; border-top: 1px solid #e5e7eb;">
          <p style="font-size: 12px; color: #9ca3af; text-align: center; margin: 0;">
            <a href="${escapeHtml(options.unsubscribeUrl)}" style="color: #9ca3af; text-decoration: underline;">Unsubscribe</a>
          </p>
        </td>
      </tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="x-apple-disable-message-reformatting">
  <meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">
  <title></title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:AllowPNG/>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <!--[if mso]>
  <style>
    table { border-collapse: collapse; }
    td { font-family: Arial, sans-serif; }
  </style>
  <![endif]-->
</head>
<body style="margin: 0; padding: 0; background-color: #f4f4f5; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%;">
  <!-- Outer table for background color -->
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f4f4f5;">
    <tr>
      <td align="center" style="padding: 24px 16px;">
        <!-- Inner table for content container -->
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border-radius: 8px;">
          <tr>
            <td style="padding: 32px 24px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 16px; line-height: 1.6; color: #1a1a1a;">
              ${bodyHtml}
            </td>
          </tr>
          ${unsubscribeFooter}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
```

**Design decisions:**
- **Table-based layout**: Required for Outlook and older email clients that don't support modern CSS layout
- **600px container**: Standard email width that works across all clients
- **Inline styles only**: No `<style>` blocks (stripped by many email clients)
- **Outlook conditional comments**: `<!--[if mso]>` ensures proper rendering in Outlook desktop
- **Unsubscribe footer slot**: Optional — included when `unsubscribeUrl` is provided

#### Example Output

For a simple email with body `<h1>Hello!</h1><p>Welcome.</p>`, the wrapper produces a complete HTML document with the body content nested inside the 600px table container, with the unsubscribe footer below.

### Performance

For batch processing many emails:
1. Parse markdown once (shared across all recipients in a batch)
2. Substitute variables per recipient

```typescript
// In the Inngest send-batch function:
const baseHtml = markdownToHtml(broadcast.bodyMarkdown);

for (const recipient of recipients) {
  const rendered = renderTemplate(baseHtml, recipient.properties);
}
```

### Variable Path Resolution

Nested property access (e.g., `property.subscription_plan`):
1. Split path by `.`
2. Walk object tree
3. Return undefined if any step is missing

## Testing

### Unit Tests

Test all functions:
- Markdown → HTML conversion (basic, GFM, edge cases)
- Variable substitution (basic, nested, missing variables)
- HTML escaping of variable values
- Plain text generation
- Full pipeline (renderEmail)
- Default value syntax
- Edge cases (empty template, empty variables, etc.)

### Property-Based Tests

- Any extracted variable, when provided, should render without errors
- Rendering with empty variables object should return template unchanged (preserve mode)
- HTML escaping should be reversible (no data loss)

## Dependencies

- `marked` — Markdown → HTML conversion

## See Also

- [Broadcast Manager Spec](./broadcast-manager.md) - Uses renderer for email personalization
- [Inngest Functions Spec](./inngest-functions.md) - Calls renderer during batch send
- [Resend Client Spec](./resend-client.md) - Receives rendered HTML for sending
- [PostHog Client Spec](./posthog-client.md) - Source of person properties for template variables
- [Data Schema Spec](../data/schema.md) - `broadcasts` table stores `body_markdown` and `body_html`
- [Security Spec](../auth/security.md) - HTML escaping rationale and threat model

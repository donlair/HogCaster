# UI Pages and Flows Spec

## Overview

Page inventory, user flows, component responsibilities, and state handling for HogCaster's web interface.

**Single-tenant:** No team management or org settings. Single admin user.

All pages server-rendered via Bun.serve + template literals. HTMX for dynamic updates.

## App Shell / Base Layout

Every authenticated page shares a common layout:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>HogCaster</title>
  <script src="/static/htmx.min.js"></script>
  <link rel="stylesheet" href="/static/styles.css">
</head>
<body hx-headers='{"X-CSRF-Token": "${csrfToken}"}'>

  <!-- Header -->
  <header>
    <nav>
      <a href="/" class="logo">HogCaster</a>
      <div class="nav-links">
        <a href="/broadcasts" hx-get="/broadcasts" hx-target="#main-content" hx-push-url="true">Broadcasts</a>
        <a href="/subscriptions" hx-get="/subscriptions" hx-target="#main-content" hx-push-url="true">Subscriptions</a>
        <a href="/settings" hx-get="/settings" hx-target="#main-content" hx-push-url="true">Settings</a>
      </div>
      <button hx-post="/api/auth/logout" hx-target="body">Logout</button>
    </nav>
  </header>

  <!-- Main content area (swapped by HTMX) -->
  <main id="main-content">
    ${content}
  </main>

  <!-- Global toast container -->
  <div id="toast-container" aria-live="polite"></div>

  <script>
    // Toast notification handler
    document.body.addEventListener('showToast', function(event) {
      const { message, type } = event.detail;
      // Create and show toast element
    });
  </script>
</body>
</html>
```

### Layout Components

| Component | Location | Responsibility |
|-----------|----------|---------------|
| Header/Nav | Fixed top | Navigation links, logo, logout button |
| Main content | `#main-content` | HTMX swap target for page content |
| Toast container | `#toast-container` | Global notification area, driven by `HX-Trigger: showToast` |

### Content Negotiation with Layout

When a route handler receives a request:

```typescript
function renderPage(content: string, req: Request): Response {
  if (isHtmxRequest(req)) {
    // HTMX request: return just the content fragment
    return new Response(content, {
      headers: { 'Content-Type': 'text/html' },
    });
  }
  // Full page request: wrap content in base layout
  return new Response(baseLayout(content, { csrfToken }), {
    headers: { 'Content-Type': 'text/html' },
  });
}
```

### Markdown Editor Rendering Pipeline

The compose page uses server-side rendering for the live preview:

```
User types in textarea
  → HTMX POST to /broadcasts/:id/preview-html (debounced 500ms)
  → Server: marked.parse(bodyMarkdown) → renderTemplate(html, sampleVars)
  → Server returns HTML fragment
  → HTMX swaps into #preview-panel
```

The preview uses sample variable data (not real recipient data) for the live preview. Real rendering happens at send time.

## Route Map

```
/
├── /login                              # Login page (unauthenticated)
├── /signup                             # First-time registration (unauthenticated)
├── /setup                              # Onboarding wizard (authenticated)
│   ├── /setup/step/1                   #   Step 1: Connect PostHog
│   ├── /setup/step/2                   #   Step 2: Connect Resend
│   └── /setup/step/3                   #   Step 3: Done
├── /broadcasts                         # List of broadcasts (authenticated)
│   ├── /broadcasts/new                 #   Create new broadcast
│   └── /broadcasts/:id                 #   View broadcast details + stats
│       ├── /broadcasts/:id/compose     #   Email editor (markdown + live preview)
│       └── /broadcasts/:id/preview     #   Preview & send confirmation
├── /subscriptions                      # Manage subscriptions (authenticated)
├── /settings                           # Connection settings (authenticated)
└── /unsubscribe/:sendId                # Public unsubscribe page (no auth)
```

## HTMX Conventions

### Content Negotiation

All page routes serve full HTML on direct navigation and HTML partials on HTMX requests. See [API Conventions](../api/conventions.md) for the `HX-Request` header pattern.

### Common Patterns

```html
<!-- Navigation links swap the main content area -->
<a href="/broadcasts" hx-get="/broadcasts" hx-target="#main-content" hx-swap="innerHTML" hx-push-url="true">
  Broadcasts
</a>

<!-- Form submissions -->
<form hx-post="/broadcasts/new" hx-target="#main-content" hx-swap="innerHTML">
  ...
</form>

<!-- Inline status updates -->
<button hx-post="/broadcasts/123/send" hx-target="#broadcast-status" hx-swap="outerHTML">
  Send Now
</button>

<!-- Polling for progress -->
<div id="send-progress" hx-get="/broadcasts/123/progress" hx-trigger="every 5s" hx-swap="outerHTML">
  ...
</div>

<!-- Toast notifications via HX-Trigger response header -->
<!-- Server sends: HX-Trigger: {"showToast": {"message": "Saved!", "type": "success"}} -->
<div id="toast-container" hx-swap-oob="true">...</div>
```

### Loading Indicators

```html
<!-- Button with loading indicator -->
<button hx-post="/api/connections/posthog/validate" hx-indicator="#validate-spinner">
  Validate
  <span id="validate-spinner" class="htmx-indicator">Validating...</span>
</button>

<!-- Content area loading -->
<div id="main-content" class="htmx-indicator-parent">
  <div class="htmx-indicator">Loading...</div>
  <!-- content -->
</div>
```

## Pages

### /login

**Purpose:** Authenticate existing users.

**Fields:**
- Email (text input, email validation)
- Password (password input)
- "Forgot password?" link → triggers reset email
- "Sign up" link → /signup

**HTMX:**
```html
<form hx-post="/login" hx-target="#login-form" hx-swap="outerHTML">
  <input type="email" name="email" required />
  <input type="password" name="password" required />
  <button type="submit" hx-indicator="#login-spinner">
    Log in
    <span id="login-spinner" class="htmx-indicator">...</span>
  </button>
</form>
```

**States:**
- Default: form visible
- Loading: spinner on submit button, fields disabled
- Error: inline error message ("Invalid credentials")
- Success: `HX-Redirect: /broadcasts` response header

### /signup

**Purpose:** Create first admin account. Blocked after first user exists.

**Fields:**
- Name (text input)
- Email (text input, email validation)
- Password (password input, min 8 chars)

**HTMX:**
```html
<form hx-post="/signup" hx-target="#signup-form" hx-swap="outerHTML">
  <input type="text" name="name" required />
  <input type="email" name="email" required />
  <input type="password" name="password" minlength="8" required />
  <button type="submit">Create Account</button>
</form>
```

**States:**
- Default: form visible
- Loading: spinner on submit
- Error: inline error ("This instance already has an admin" on 403)
- Success: `HX-Redirect: /setup`

### /setup

**Purpose:** Onboarding flow to connect PostHog and Resend.

**Steps (wizard):**

1. **Connect PostHog**
   - PostHog instance URL (text, default: `https://us.posthog.com`)
   - Personal API key (password input)
     - Helper text: "This key will be stored securely server-side via Supabase Vault. Never use Personal API Keys in frontend code."
   - Project ID (text input)
   - "Validate" button — calls API, shows success/error
   - "Skip for now" link

2. **Connect Resend**
   - Resend API key (password input)
   - From email (text, email validation)
   - From name (text, optional)
   - "Validate" button — calls API, shows success/error
   - "Skip for now" link

3. **Done**
   - Summary of connected services
   - "Go to Broadcasts" button

**HTMX:**
```html
<!-- Step 1: Validate PostHog connection -->
<button hx-post="/api/connections/posthog/validate"
        hx-target="#posthog-status"
        hx-swap="outerHTML"
        hx-indicator="#posthog-spinner"
        hx-include="[name='posthogUrl'],[name='posthogApiKey'],[name='posthogProjectId']">
  Validate
</button>
<span id="posthog-spinner" class="htmx-indicator">Validating...</span>
<div id="posthog-status"></div>

<!-- Step navigation -->
<button hx-get="/setup/step/2" hx-target="#setup-wizard" hx-swap="innerHTML">
  Next
</button>
```

**States:**
- Each step: default, validating (spinner), valid (checkmark), error (inline message)
- Progress indicator showing current step (1/3, 2/3, 3/3)

### /broadcasts

**Purpose:** List all broadcasts.

**Content:**
- Table/list of broadcasts with columns: Name, Status, Cohort, Recipients, Sent Date, Stats
- Status badges: `draft` (gray), `sending` (blue/pulse), `sent` (green), `failed` (red), `paused` (yellow)
- "New Broadcast" button → /broadcasts/new
- Filter by status (dropdown or tabs)
- Pagination controls

**HTMX:**
```html
<!-- Status filter tabs -->
<div hx-get="/broadcasts?status=draft" hx-target="#broadcast-table" hx-swap="outerHTML" hx-push-url="true">
  Draft
</div>

<!-- Broadcast table with pagination -->
<table id="broadcast-table">
  <tbody>
    <tr hx-get="/broadcasts/123" hx-target="#main-content" hx-swap="innerHTML" hx-push-url="true">
      <td>January Newsletter</td>
      <td><span class="badge badge-sent">sent</span></td>
      <td>Active Users</td>
      <td>1,247</td>
    </tr>
  </tbody>
</table>

<!-- Pagination -->
<nav hx-get="/broadcasts?offset=20" hx-target="#broadcast-table" hx-swap="outerHTML">
  Next →
</nav>
```

**States:**
- Loading: skeleton rows
- Empty: "No broadcasts yet. Create your first broadcast." with CTA button
- Error: "Failed to load broadcasts. Try again." with retry button
- Data: table with rows

### /broadcasts/new

**Purpose:** Create a new broadcast draft.

**Fields:**
- Name (text input)
- Cohort picker (dropdown populated from PostHog API)
- Recipient count display (fetched after cohort selection, shows subscribed count)

**HTMX:**
```html
<form hx-post="/broadcasts/new" hx-target="#main-content" hx-swap="innerHTML">
  <input type="text" name="name" required />

  <!-- Cohort picker loads cohorts on page load -->
  <select name="cohortId"
          hx-get="/api/cohorts/recipient-count"
          hx-target="#recipient-count"
          hx-swap="innerHTML"
          hx-trigger="change"
          hx-include="[name='cohortId']">
    <option value="">Select a cohort...</option>
  </select>

  <div id="recipient-count"></div>

  <button type="submit">Create Draft</button>
</form>
```

**Behavior:** On submit, creates draft broadcast and redirects (via `HX-Redirect`) to `/broadcasts/:id/compose`.

### /broadcasts/:id/compose

**Purpose:** Edit broadcast email content (markdown).

**Fields:**
- Subject line (text input, supports `{{variable}}` syntax)
- Body markdown (textarea)
- From email (pre-filled from Resend connection, editable)
- From name (pre-filled, editable)
- Reply-to (text, optional)

**Features:**
- Variable insertion helper: button/dropdown to insert `{{firstName}}`, `{{email}}`, `{{properties.X}}`
- Live preview panel (renders markdown → HTML with sample data)

**HTMX:**
```html
<!-- Auto-save on change (debounced) -->
<form hx-patch="/broadcasts/123"
      hx-trigger="keyup changed delay:1s from:input, keyup changed delay:1s from:textarea"
      hx-target="#save-status"
      hx-swap="innerHTML"
      hx-indicator="#save-indicator">

  <input type="text" name="subject" value="{{broadcast.subject}}" />
  <textarea name="bodyMarkdown">{{broadcast.bodyMarkdown}}</textarea>

  <div id="save-status">
    <span id="save-indicator" class="htmx-indicator">Saving...</span>
    <span>Saved</span>
  </div>
</form>

<!-- Live preview updates -->
<div id="preview-panel"
     hx-post="/broadcasts/123/preview-html"
     hx-trigger="keyup changed delay:500ms from:#compose-form textarea"
     hx-swap="innerHTML"
     hx-include="#compose-form">
  <!-- Rendered HTML preview -->
</div>

<!-- Variable insertion -->
<button onclick="insertVariable('{{firstName}}')">Insert First Name</button>
```

**States:**
- Auto-save on change (debounced, PATCH to API)
- Saving indicator ("Saved" / "Saving...")
- Error: toast notification on save failure (via `HX-Trigger: showToast`)

### /broadcasts/:id/preview

**Purpose:** Final review before sending.

**Content:**
- Broadcast summary (name, cohort, recipient count)
- Email preview (rendered Markdown → HTML with sample variables)
- Subject line preview
- Recipient count: "Will send to X recipients (Y unsubscribed excluded)"
- "Send Now" button (primary action)
- "Back to Edit" link

**HTMX:**
```html
<!-- Send button triggers confirmation -->
<button hx-post="/broadcasts/123/send"
        hx-target="#send-area"
        hx-swap="outerHTML"
        hx-confirm="This will send 1,247 emails. Are you sure?">
  Send Now
</button>

<!-- After confirmation, server returns progress component -->
<div id="send-area">
  <!-- Replaced with SendProgress component on send -->
</div>
```

**States:**
- Default: preview displayed with send button
- Confirming: browser-native confirm dialog via `hx-confirm`
- Sending: button replaced with progress indicator
- Sent: redirect to broadcast detail page (via `HX-Redirect`)

### /broadcasts/:id (detail view)

**Purpose:** View broadcast details and stats after sending.

**Content:**
- Broadcast metadata (name, cohort, sent date, status)
- Stats dashboard (BroadcastStats component):
  - Total recipients
  - Sent / Delivered / Opened / Clicked / Bounced / Complained
  - Delivery rate, open rate, click rate as percentages
- Send progress (if status = `sending`): progress bar with batch count

**HTMX:**
```html
<!-- Stats polling while sending -->
<div id="broadcast-stats"
     hx-get="/broadcasts/123/stats"
     hx-trigger="every 5s [status=='sending']"
     hx-swap="outerHTML">
  <div class="stats-grid">
    <div>Sent: 847 / 1,247</div>
    <div>Failed: 3</div>
  </div>
  <progress value="850" max="1247"></progress>
</div>
```

**States:**
- Loading: skeleton content
- Sending: progress bar with real-time stats (polling every 5s via `hx-trigger`)
- Sent: full stats displayed, polling stops
- Failed: error message with details

**Stats Polling Stop Conditions:**

Stats polling uses `hx-trigger="every 5s"` which runs continuously while the element is in the DOM. The server controls when polling stops:

- **When status is `sending`:** The server returns the stats partial WITH the `hx-trigger="every 5s"` attribute, so polling continues.
- **When status is `sent` or `failed`:** The server returns the final stats partial WITHOUT the `hx-trigger` attribute, which stops polling.
- This is a **server-driven polling stop**: the server decides when to stop by omitting the polling trigger from the response.
- If the user navigates away (HTMX swaps out `#main-content`), the polling element is removed from the DOM and polling stops automatically.

### /subscriptions

**Purpose:** View and manage email subscriptions.

**Content:**
- Table: Email, PostHog Distinct ID, Status, Updated At
- Status badges: `subscribed` (green), `unsubscribed` (red), `bounced` (orange), `complained` (red)
- Search by email
- Filter by status
- Inline status toggle (admin action)
- Pagination controls

**HTMX:**
```html
<!-- Search with debounce -->
<input type="text" name="search"
       hx-get="/subscriptions"
       hx-target="#subscription-table"
       hx-swap="outerHTML"
       hx-trigger="keyup changed delay:300ms"
       hx-include="[name='status']"
       placeholder="Search by email..." />

<!-- Status filter -->
<select name="status"
        hx-get="/subscriptions"
        hx-target="#subscription-table"
        hx-swap="outerHTML"
        hx-include="[name='search']">
  <option value="">All</option>
  <option value="subscribed">Subscribed</option>
  <option value="unsubscribed">Unsubscribed</option>
  <option value="bounced">Bounced</option>
  <option value="complained">Complained</option>
</select>

<!-- Inline status toggle -->
<button hx-patch="/subscriptions/sub_123"
        hx-target="closest tr"
        hx-swap="outerHTML"
        hx-vals='{"status": "unsubscribed"}'>
  Unsubscribe
</button>
```

**States:**
- Loading: skeleton rows
- Empty: "No subscriptions yet. Subscriptions are created automatically when you send broadcasts."
- Error: retry banner

### /settings

**Purpose:** Manage PostHog and Resend connections.

**Content:**
- PostHog connection card: instance URL, project ID, status indicator, "Update" and "Remove" buttons
- Resend connection card: from email, from name, status indicator, "Update" and "Remove" buttons
- If not connected: "Set up" button for each

**HTMX:**
```html
<!-- Connection card with inline update -->
<div id="posthog-connection" class="card">
  <h3>PostHog</h3>
  <p>Connected to us.posthog.com (Project 12345)</p>

  <button hx-get="/settings/posthog/edit"
          hx-target="#posthog-connection"
          hx-swap="outerHTML">
    Update
  </button>

  <button hx-delete="/api/connections/posthog"
          hx-target="#posthog-connection"
          hx-swap="outerHTML"
          hx-confirm="Remove PostHog connection?">
    Remove
  </button>
</div>
```

### /unsubscribe/:sendId (public)

**Purpose:** Allow email recipients to unsubscribe without authentication.

**Content:**
- Email being unsubscribed
- "Confirm Unsubscribe" button
- Success message after confirmation

**HTMX:**
```html
<form hx-post="/unsubscribe/send_abc123"
      hx-target="#unsubscribe-content"
      hx-swap="outerHTML">
  <p>Unsubscribe <strong>user@example.com</strong> from future emails?</p>
  <button type="submit">Confirm Unsubscribe</button>
</form>
```

**States:**
- Loading: spinner
- Default: confirmation form
- Success: "You've been unsubscribed" message
- Not found: "This link is invalid or expired"
- Already unsubscribed: "You're already unsubscribed"

## Key Components

### CohortPicker

Dropdown that loads cohorts from PostHog API.

- Fetches cohorts via HTMX on page load
- Shows cohort name + member count
- Loading state: skeleton dropdown
- Error state: "Failed to load cohorts" with retry
- After selection: triggers recipient count fetch via `hx-trigger="change"`

**Lifecycle:**

On page load, the picker makes an HTMX request to `GET /api/cohorts` to populate the dropdown options.

- **PostHog not connected:** The endpoint returns an error and the picker shows: "Connect PostHog to load cohorts" with a link to /settings.
- **PostHog API temporarily unavailable (502/timeout):** The picker shows: "Failed to load cohorts" with a "Retry" button (`hx-get="/api/cohorts"` to reload the picker).
- **Successful load:** Each `<option>` displays: "Cohort Name (X members)".

When the user selects a cohort, the `hx-trigger="change"` fires a request to `GET /api/cohorts/:id/count` which returns the PostHog cohort count. The recipient count is displayed below the picker.

**State list:**

1. **Loading** — Skeleton dropdown while `GET /api/cohorts` is in flight
2. **Error** — PostHog API unavailable (502/timeout). Shows "Failed to load cohorts" + Retry button
3. **Unconfigured** — PostHog not connected. Shows "Connect PostHog to load cohorts" + link to /settings
4. **Loaded** — Dropdown populated with cohort options ("Cohort Name (X members)")
5. **(on select) Fetching Count** — Spinner next to picker while `GET /api/cohorts/:id/count` resolves
6. **Count Displayed** — Recipient count shown below the picker

### EmailComposer

Markdown editor for broadcast email content.

- Subject line input with variable support
- Markdown body textarea
- Variable insertion toolbar
- Auto-save (debounced PATCH via `hx-trigger="keyup changed delay:1s"`)
- Live preview panel (HTMX partial refresh)
- Save status indicator

**Markdown editor details:**

- The markdown textarea is a plain `<textarea>` element (no rich editor library in v1).
- The live preview uses server-side rendering: the textarea content is sent via HTMX POST to `/broadcasts/:id/preview-html`.
- The server rendering pipeline: `marked.parse(bodyMarkdown)` → `renderTemplate(html, sampleVariables)` → returns HTML fragment.
- Sample variables used for preview: `{ firstName: "Jane", lastName: "Doe", email: "jane@example.com", company: "Acme" }`.
- Missing variables in the template render as empty strings (not an error).
- The preview request is debounced at 500ms (`hx-trigger="keyup changed delay:500ms"`) to avoid excessive server requests.

### SendProgress

Real-time progress indicator during broadcast sends.

- Progress bar: `(sent + failed) / totalRecipients`
- Batch counter: "Batch X of Y"
- Stats: sent, failed counts
- Polls via `hx-trigger="every 5s"` while status = `sending`
- Transitions to stats view on completion (server returns final stats partial)

### BroadcastStats

Statistics dashboard for sent broadcasts.

- Delivery funnel: Sent → Delivered → Opened → Clicked
- Rates as percentages
- Bounce and complaint counts with visual indicators
- No charts in v1 — plain numbers with visual hierarchy

## User Flows

### Onboarding Flow

```
Sign Up → /setup (Connect PostHog) → /setup (Connect Resend) → /broadcasts
```

### Create and Send Broadcast Flow

```
/broadcasts → "New" → /broadcasts/new (pick cohort)
  → /broadcasts/:id/compose (write markdown email)
  → /broadcasts/:id/preview (review + confirm)
  → /broadcasts/:id (monitor progress + view stats)
```

### View Stats Flow

```
/broadcasts → click broadcast row → /broadcasts/:id (stats view)
```

## Error and Loading Patterns

### Loading States

- **Page level:** Full-page skeleton matching content layout
- **Component level:** Skeleton placeholders (gray rectangles matching content shape)
- **Action level:** Button spinner via `hx-indicator` + disabled state

### Error States

- **Page level:** Error banner with retry button (`hx-get` to reload), preserves navigation
- **Component level:** Inline error message with retry (`hx-get` on retry button)
- **Action level:** Toast notification (via `HX-Trigger: showToast`) for non-blocking errors; inline swap for blocking errors

### Empty States

Each list page has a custom empty state with:
- Descriptive message explaining what would appear
- Primary action CTA button when applicable

### Error Recovery Patterns

Specific recovery behaviors for each failure mode:

- **Connection save fails:** Show inline error under the form. User can retry. No data is lost (form values preserved via `hx-preserve`).
- **Broadcast save fails:** Toast error "Failed to save". Auto-save retries on next keystroke. Draft content preserved in textarea.
- **Send fails:** Toast error with details. Broadcast status remains `draft`. User can retry send.
- **Cohort fetch fails:** CohortPicker shows retry button. Previously loaded data is not cleared.
- **Session expired (401):** Redirect to /login via `HX-Redirect`. After login, redirect back to previous page.

### Toast Notifications

Implemented via `HX-Trigger` response header and a global listener:

```html
<!-- Global toast container -->
<div id="toast-container" hx-on="showToast: showToastMessage(event.detail)"></div>
```

- **Success:** Green, auto-dismiss (3s) — "Broadcast created", "Settings saved"
- **Error:** Red, persistent until dismissed — "Failed to save", "Send failed"
- **Info:** Blue, auto-dismiss (5s) — "Saving...", "Broadcast is sending"

## Responsive Design

### Approach

HogCaster uses a **mobile-first** CSS strategy with minimal custom CSS. The styling is utility-based using a small set of custom utility classes in `styles.css` (no external CSS framework). The goal is a functional admin UI, not a polished consumer product.

### Breakpoints

| Breakpoint | Width | Target |
|------------|-------|--------|
| Default | < 640px | Mobile (stacked layouts) |
| `sm` | >= 640px | Large mobile / small tablet |
| `md` | >= 768px | Tablet |
| `lg` | >= 1024px | Desktop |

```css
/* styles.css breakpoint pattern */
.container { max-width: 100%; padding: 1rem; }

@media (min-width: 768px) {
  .container { max-width: 768px; margin: 0 auto; }
}

@media (min-width: 1024px) {
  .container { max-width: 1024px; }
}
```

### Layout Behavior Per Page

| Page | Mobile (< 768px) | Desktop (>= 768px) |
|------|-------------------|---------------------|
| `/login`, `/signup` | Centered form, full width | Centered form, max-width 400px |
| `/setup` | Stacked wizard steps, full width | Centered card, max-width 600px |
| `/broadcasts` | Table → card/list view | Full table with columns |
| `/broadcasts/:id/compose` | Stacked: editor above preview | Side-by-side: editor left, preview right |
| `/broadcasts/:id` (stats) | Stats in stacked cards | Stats in grid (2-3 columns) |
| `/subscriptions` | Table → card view, search above | Full table with inline search |
| `/settings` | Stacked connection cards | Side-by-side connection cards |
| Nav header | Hamburger menu | Horizontal link bar |

### Touch Targets

All interactive elements (buttons, links, form controls) must meet a minimum touch target size of **44×44px** on mobile breakpoints. This applies to:
- Navigation links
- Form submit buttons
- Table row tap targets
- Filter/tab controls
- The unsubscribe confirmation button (public page)

### Accessibility

- All form inputs have associated `<label>` elements
- Interactive elements have visible focus styles (`:focus-visible` outline)
- Color contrast meets WCAG 2.1 AA (4.5:1 for text, 3:1 for large text)
- The toast container uses `aria-live="polite"` (already in base layout)
- Navigation uses `<nav>` landmark
- Loading states include `aria-busy="true"` on the loading container
- Status badges use both color and text (not color alone)
- The compose page preview panel is marked `aria-label="Email preview"`

## See Also

- [API Conventions Spec](../api/conventions.md) — Content negotiation and HTMX response headers
- [API Endpoints Spec](../api/endpoints.md) — API calls and HTMX partials
- [Broadcast Manager Spec](../modules/broadcast-manager.md) — broadcast state machine
- [Authentication Spec](../auth/authentication.md) — login/signup flows

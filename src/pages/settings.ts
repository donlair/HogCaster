export function renderSettingsPage(): string {
  return `<h1>Settings</h1>
  <p>Manage PostHog and Resend credentials.</p>
  <div class="row">
    <button hx-get="/api/connections" hx-target="#connections-status" hx-swap="innerHTML">Refresh Connection Status</button>
  </div>
  <pre id="connections-status" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px">Click refresh.</pre>`;
}

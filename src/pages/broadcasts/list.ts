export function renderBroadcastListPage(): string {
  return `<h1>Broadcasts</h1>
  <p><a href="/broadcasts/new">Create a new broadcast</a></p>
  <div hx-get="/api/broadcasts" hx-trigger="load" hx-target="#broadcast-list" hx-swap="innerHTML">Loading...</div>
  <pre id="broadcast-list" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px"></pre>`;
}

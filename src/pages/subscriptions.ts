export function renderSubscriptionsPage(): string {
  return `<h1>Subscriptions</h1>
  <div class="row">
    <input id="status" placeholder="status filter (optional)" />
    <button hx-get="/api/subscriptions" hx-target="#subs" hx-swap="innerHTML">Load Subscriptions</button>
  </div>
  <pre id="subs" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;margin-top:10px"></pre>`;
}

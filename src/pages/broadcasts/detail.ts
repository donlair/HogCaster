export function renderBroadcastDetailPage(id: string): string {
  return `<h1>Broadcast ${id}</h1>
  <div class="row">
    <button hx-get="/api/broadcasts/${id}" hx-target="#detail" hx-swap="innerHTML">Refresh Detail</button>
    <button hx-post="/api/broadcasts/${id}/send" hx-target="#detail" hx-swap="innerHTML">Send</button>
  </div>
  <pre id="detail" style="background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;margin-top:10px"></pre>`;
}

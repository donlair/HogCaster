export function renderLayout(params: {
  title: string;
  content: string;
  fullPage?: boolean;
  isLoggedIn?: boolean;
}): string {
  if (!params.fullPage) {
    return params.content;
  }

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${params.title}</title>
  <style>
    :root { --bg:#f3f6ef; --ink:#102a43; --panel:#ffffff; --accent:#176087; --soft:#dce8d5; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: "IBM Plex Sans", "Avenir Next", sans-serif; background: radial-gradient(circle at 20% 0%, #ffffff, var(--bg)); color: var(--ink); }
    .shell { max-width: 1040px; margin: 0 auto; padding: 24px; }
    .nav { display:flex; gap:12px; flex-wrap:wrap; margin-bottom: 20px; }
    .nav a { text-decoration:none; color: var(--accent); padding: 8px 10px; border-radius: 8px; background: var(--soft); }
    .card { background: var(--panel); border-radius: 12px; padding: 20px; box-shadow: 0 6px 20px rgba(16,42,67,0.08); }
    .grid { display:grid; gap: 14px; }
    .row { display:flex; gap:10px; flex-wrap:wrap; }
    input, textarea, button, select { font: inherit; padding: 10px; border-radius: 8px; border: 1px solid #c8d7e1; }
    button { background: var(--accent); color: #fff; border: 0; cursor: pointer; }
    h1, h2, h3 { font-family: "Source Serif 4", Georgia, serif; margin-top: 0; }
  </style>
  <script src="https://unpkg.com/htmx.org@1.9.12"></script>
</head>
<body>
  <main class="shell">
    <nav class="nav">
      ${
        params.isLoggedIn
          ? `<a href="/broadcasts">Broadcasts</a>
      <a href="/subscriptions">Subscriptions</a>
      <a href="/settings">Settings</a>
      <a href="/setup">Setup</a>
      <form method="POST" action="/api/auth/logout" style="margin:0"><button type="submit" style="background:var(--soft);color:var(--accent);border:0;padding:8px 10px;border-radius:8px;cursor:pointer;font:inherit">Logout</button></form>`
          : `<a href="/login">Login</a>`
      }
    </nav>
    <section id="content" class="card">${params.content}</section>
  </main>
</body>
</html>`;
}

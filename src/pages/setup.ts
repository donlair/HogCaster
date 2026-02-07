export function renderSetupPage(): string {
  return `<h1>Setup Wizard</h1>
  <div class="row">
    <article class="card" style="flex:1; min-width:260px">
      <h3>Step 1: Connect PostHog</h3>
      <form class="grid" hx-post="/api/connections/posthog" hx-target="#setup-output" hx-swap="innerHTML">
        <input name="instanceUrl" placeholder="https://us.posthog.com" required />
        <input name="projectId" placeholder="Project ID" required />
        <input name="apiKey" placeholder="Read API Key" required />
        <input name="projectApiKey" placeholder="Project API Key" required />
        <button type="submit">Connect PostHog</button>
      </form>
    </article>
    <article class="card" style="flex:1; min-width:260px">
      <h3>Step 2: Connect Resend</h3>
      <form class="grid" hx-post="/api/connections/resend" hx-target="#setup-output" hx-swap="innerHTML">
        <input name="fromEmail" placeholder="from@example.com" required />
        <input name="fromName" placeholder="Sender name" />
        <input name="apiKey" placeholder="Resend API key" required />
        <button type="submit">Connect Resend</button>
      </form>
    </article>
  </div>
  <div id="setup-output" style="margin-top:12px"></div>`;
}

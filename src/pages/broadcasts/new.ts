export function renderBroadcastNewPage(): string {
  return `<h1>New Broadcast</h1>
  <form class="grid" method="POST" action="/api/broadcasts">
    <input name="name" placeholder="Name" required />
    <input name="cohortId" placeholder="Cohort ID" required />
    <input name="subject" placeholder="Subject" required />
    <textarea name="bodyMarkdown" rows="8" placeholder="Write markdown..." required></textarea>
    <button type="submit">Create Draft</button>
  </form>`;
}

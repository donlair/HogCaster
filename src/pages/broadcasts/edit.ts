export function renderBroadcastEditPage(id: string): string {
  return `<h1>Edit Broadcast ${id}</h1>
  <form class="grid" method="POST" action="/api/broadcasts/${id}">
    <input name="name" placeholder="Name" />
    <input name="subject" placeholder="Subject" />
    <textarea name="bodyMarkdown" rows="8" placeholder="Write markdown..."></textarea>
    <button type="submit">Save Draft</button>
  </form>`;
}

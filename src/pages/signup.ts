export function renderSignupPage(): string {
  return `<h1>Create Admin</h1>
  <form class="grid" method="POST" action="/api/auth/signup">
    <label>Email <input type="email" name="email" required /></label>
    <label>Password <input type="password" name="password" required /></label>
    <button type="submit">Create Account</button>
  </form>`;
}

export function renderLoginPage(): string {
  return `<h1>Login</h1>
  <form class="grid" method="POST" action="/api/auth/login">
    <label>Email <input type="email" name="email" required /></label>
    <label>Password <input type="password" name="password" required /></label>
    <button type="submit">Sign In</button>
  </form>`;
}

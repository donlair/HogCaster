export function renderLoginPage(): string {
  return `<h1>Login</h1>
  <form class="grid" id="login-form">
    <label>Email <input type="email" name="email" required /></label>
    <label>Password <input type="password" name="password" required /></label>
    <button type="submit">Sign In</button>
    <div id="login-error" role="alert" style="color:red"></div>
  </form>
  <script>
    document.getElementById("login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.target;
      const err = document.getElementById("login-error");
      err.textContent = "";
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: form.email.value,
            password: form.password.value
          })
        });
        if (res.ok) {
          const data = await res.json();
          window.location.href = data.data?.redirectTo || "/broadcasts";
        } else {
          const data = await res.json();
          err.textContent = data.error?.message || data.error || "Login failed";
        }
      } catch {
        err.textContent = "Network error";
      }
    });
  </script>`;
}

export function renderSignupPage(): string {
  return `<h1>Create Admin</h1>
  <form class="grid" id="signup-form">
    <label>Email <input type="email" name="email" required /></label>
    <label>Password <input type="password" name="password" required /></label>
    <button type="submit">Create Account</button>
    <div id="signup-error" role="alert" style="color:red"></div>
  </form>
  <script>
    document.getElementById("signup-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.target;
      const err = document.getElementById("signup-error");
      err.textContent = "";
      try {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: form.email.value,
            password: form.password.value
          })
        });
        if (res.ok) {
          window.location.href = "/login";
        } else {
          const data = await res.json();
          err.textContent = data.error?.message || data.error || "Signup failed";
        }
      } catch {
        err.textContent = "Network error";
      }
    });
  </script>`;
}

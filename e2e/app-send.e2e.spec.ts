import "./load-env";
import { expect, test } from "@playwright/test";

function extractCsrfToken(setCookieHeaders: string[]): string | null {
  for (const header of setCookieHeaders) {
    const chunks = header.split(";");
    const tokenPart = chunks.find((chunk) => chunk.trim().startsWith("csrf_token="));
    if (!tokenPart) {
      continue;
    }
    const value = tokenPart.trim().slice("csrf_token=".length);
    if (value) {
      return decodeURIComponent(value);
    }
  }

  return null;
}

function env(name: string): string | null {
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

test.describe("app send flow e2e", () => {
  test("login -> connections -> preflight -> send", async ({ request, baseURL }) => {
    const email = env("E2E_APP_EMAIL");
    const password = env("E2E_APP_PASSWORD");
    const broadcastId = env("E2E_BROADCAST_ID");

    test.skip(
      !email || !password || !broadcastId,
      "Set E2E_APP_EMAIL, E2E_APP_PASSWORD, and E2E_BROADCAST_ID to run app send-flow E2E."
    );

    const login = await request.post(`${baseURL}/api/auth/login`, {
      data: { email, password }
    });
    expect(login.status(), await login.text()).toBe(200);
    const csrfToken = extractCsrfToken(
      login
        .headersArray()
        .filter((header) => header.name.toLowerCase() === "set-cookie")
        .map((header) => header.value)
    );
    expect(typeof csrfToken).toBe("string");

    const loginJson = (await login.json()) as { data?: { accessToken?: string } };
    const accessToken = loginJson.data?.accessToken;
    expect(typeof accessToken).toBe("string");

    const authHeaders = {
      authorization: `Bearer ${accessToken ?? ""}`
    };

    const connections = await request.get(`${baseURL}/api/connections`, {
      headers: authHeaders
    });
    expect(connections.status(), await connections.text()).toBe(200);

    const preflight = await request.post(`${baseURL}/api/broadcasts/${broadcastId}/preflight`, {
      headers: {
        ...authHeaders,
        "x-csrf-token": csrfToken ?? ""
      }
    });
    expect([200, 422]).toContain(preflight.status());

    if (preflight.status() === 422) {
      const payload = (await preflight.json()) as { checks?: unknown[] };
      expect(Array.isArray(payload.checks)).toBeTruthy();
      return;
    }

    const send = await request.post(`${baseURL}/api/broadcasts/${broadcastId}/send`, {
      headers: {
        ...authHeaders,
        "x-csrf-token": csrfToken ?? ""
      }
    });
    expect([202, 409]).toContain(send.status());
  });
});

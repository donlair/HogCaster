const SESSION_COOKIE_NAMES = ["sb-access-token", "access_token", "session"] as const;

export function parseCookies(header: string | null): Record<string, string> {
  if (!header) {
    return {};
  }

  return header
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce<Record<string, string>>((acc, part) => {
      const index = part.indexOf("=");
      if (index < 0) {
        return acc;
      }

      const key = part.slice(0, index).trim();
      const value = decodeURIComponent(part.slice(index + 1).trim());
      acc[key] = value;
      return acc;
    }, {});
}

export function extractSessionToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader?.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }

  const cookies = parseCookies(request.headers.get("cookie"));
  for (const name of SESSION_COOKIE_NAMES) {
    const token = cookies[name];
    if (token) {
      return token;
    }
  }

  return null;
}

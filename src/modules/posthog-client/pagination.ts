export interface PostHogApiList<T> {
  results?: T[];
  next?: string | null;
}

export function parseNextOffset(next: string | null | undefined): number | null {
  if (!next) {
    return null;
  }

  try {
    const url = new URL(next);
    const offset = url.searchParams.get("offset");
    if (offset === null) {
      return null;
    }

    const parsed = Number(offset);
    return Number.isFinite(parsed) ? parsed : null;
  } catch (error) {
    console.warn("Failed to parse PostHog pagination URL", {
      next,
      error: String(error)
    });
    return null;
  }
}

export function parseNextPath(next: string | null | undefined): string | null {
  if (!next) {
    return null;
  }

  try {
    const url = new URL(next);
    return `${url.pathname}${url.search}`;
  } catch (error) {
    console.warn("Failed to parse PostHog pagination URL", {
      next,
      error: String(error)
    });
    return null;
  }
}

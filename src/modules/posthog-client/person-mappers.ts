import type { PostHogMember } from "./types";

export interface PostHogCandidate {
  email: string;
  posthogDistinctId: string | null;
}

export function extractMemberEmail(member: { properties?: Record<string, unknown> }): string | null {
  const value = member.properties?.email;
  return typeof value === "string" ? value : null;
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function toPostHogCandidate(member: PostHogMember): PostHogCandidate | null {
  const rawEmail = extractMemberEmail(member);
  if (!rawEmail) {
    return null;
  }

  const email = normalizeEmail(rawEmail);
  if (!email.includes("@")) {
    return null;
  }

  const firstId = member.distinct_ids?.[0];
  const posthogDistinctId = typeof firstId === "string" && firstId.length > 0 ? firstId : null;

  return { email, posthogDistinctId };
}

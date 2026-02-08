/**
 * Standalone diagnostic script to validate PostHog API responses against our TypeScript types.
 *
 * Usage:
 *   POSTHOG_API_KEY=phx_xxx \
 *   POSTHOG_INSTANCE_URL=https://us.posthog.com \
 *   POSTHOG_PROJECT_ID=12345 \
 *   bun run validate:posthog
 */

import { config as loadEnv } from "dotenv";
import { z } from "zod";
import { createPostHogClient } from "../src/modules/posthog-client/client";

loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

// ── Env vars ────────────────────────────────────────────────────────────────

const POSTHOG_API_KEY = process.env.POSTHOG_API_KEY;
const POSTHOG_INSTANCE_URL = process.env.POSTHOG_INSTANCE_URL;
const POSTHOG_PROJECT_ID = process.env.POSTHOG_PROJECT_ID;

if (!POSTHOG_API_KEY || !POSTHOG_INSTANCE_URL || !POSTHOG_PROJECT_ID) {
  console.error(`Missing required environment variables.

Usage:
  POSTHOG_API_KEY=phx_xxx \\
  POSTHOG_INSTANCE_URL=https://us.posthog.com \\
  POSTHOG_PROJECT_ID=12345 \\
  bun run validate:posthog`);
  process.exit(1);
}

// After the guard above, these are guaranteed to be strings
const apiKey = POSTHOG_API_KEY;
const instanceUrl = POSTHOG_INSTANCE_URL;
const projectId = POSTHOG_PROJECT_ID;

// ── Zod schemas for real PostHog API shapes ─────────────────────────────────

const PostHogCohortApiSchema = z
  .object({
    id: z.number(),
    name: z.string(),
    description: z.string().nullable().optional(),
    created_at: z.string(),
    created_by: z.unknown().optional(),
    is_calculating: z.boolean(),
    is_static: z.boolean(),
    count: z.number().nullable().optional(),
    groups: z.array(z.unknown()).optional(),
    last_calculation: z.string().nullable().optional(),
  })
  .passthrough();

const PostHogPersonApiSchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    uuid: z.string(),
    created_at: z.string(),
    properties: z.record(z.unknown()),
    is_identified: z.boolean(),
    distinct_ids: z.array(z.string()),
  })
  .passthrough();

function listResponseSchema<T extends z.ZodTypeAny>(itemSchema: T) {
  return z.object({
    results: z.array(itemSchema),
    next: z.string().nullable().optional(),
    previous: z.string().nullable().optional(),
  });
}

// ── Field maps for our TS types (runtime reflection impossible) ─────────────

const TS_COHORT_FIELDS: Record<string, string> = {
  id: "string | number",
  name: "string | undefined",
};

const TS_MEMBER_FIELDS: Record<string, string> = {
  distinct_id: "string | undefined",
  email: "string | undefined",
  properties: "Record<string, unknown> | undefined",
};

// ── Helpers ─────────────────────────────────────────────────────────────────

function section(title: string) {
  console.log(`\n${"═".repeat(60)}`);
  console.log(`  ${title}`);
  console.log(`${"═".repeat(60)}`);
}

function subsection(title: string) {
  console.log(`\n── ${title} ${"─".repeat(Math.max(0, 54 - title.length))}`);
}

function compareFields(
  label: string,
  tsFields: Record<string, string>,
  apiSample: Record<string, unknown>
) {
  const apiKeys = Object.keys(apiSample);
  const tsKeys = Object.keys(tsFields);

  const inApiNotInType = apiKeys.filter((k) => !tsKeys.includes(k));
  const inTypeNotInApi = tsKeys.filter((k) => !apiKeys.includes(k));

  subsection(`${label}: Field comparison`);

  console.log(`  TS type fields:  ${tsKeys.join(", ")}`);
  console.log(`  API fields:      ${apiKeys.join(", ")}`);

  if (inApiNotInType.length > 0) {
    console.log("\n  ⚠ Fields in API but NOT in TS type:");
    for (const key of inApiNotInType) {
      const val = apiSample[key];
      const inferredType =
        val === null ? "null" : Array.isArray(val) ? "array" : typeof val;
      console.log(`    + ${key}: ${inferredType} (sample: ${JSON.stringify(val)?.slice(0, 80)})`);
    }
  } else {
    console.log("\n  ✓ No extra API fields missing from TS type.");
  }

  if (inTypeNotInApi.length > 0) {
    console.log("\n  ⚠ Fields in TS type but NOT in API response:");
    for (const key of inTypeNotInApi) {
      console.log(`    - ${key}: ${tsFields[key]}`);
    }
  } else {
    console.log("\n  ✓ All TS type fields present in API response.");
  }
}

function checkNamingMismatches(apiSample: Record<string, unknown>) {
  const knownMismatches: Array<{
    apiField: string;
    tsField: string;
    note: string;
  }> = [];

  if ("distinct_ids" in apiSample && !("distinct_id" in apiSample)) {
    knownMismatches.push({
      apiField: "distinct_ids",
      tsField: "distinct_id",
      note: "API returns array 'distinct_ids', TS type uses singular 'distinct_id'",
    });
  }

  if (
    "properties" in apiSample &&
    typeof apiSample.properties === "object" &&
    apiSample.properties !== null
  ) {
    const props = apiSample.properties as Record<string, unknown>;
    if ("email" in props) {
      knownMismatches.push({
        apiField: "properties.email",
        tsField: "email",
        note: "Email lives inside 'properties' object, not at top level",
      });
    }
  }

  if (knownMismatches.length > 0) {
    subsection("Naming / structure mismatches");
    for (const m of knownMismatches) {
      console.log(`  ⚠ ${m.note}`);
      console.log(`    API: ${m.apiField}  →  TS: ${m.tsField}`);
    }
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

async function rawFetch(path: string): Promise<unknown> {
  const base = instanceUrl.replace(/\/$/, "");
  const res = await fetch(`${base}${path}`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

async function main() {
  const client = createPostHogClient({
    instanceUrl,
    apiKey,
    projectApiKey: "",
    projectId,
  });

  // ── Cohorts ─────────────────────────────────────────────────────────────

  section("COHORTS");

  subsection("Endpoint discovery");
  const environmentsPath = `/api/environments/${projectId}/cohorts?limit=100`;
  const projectsPath = `/api/projects/${projectId}/cohorts?limit=100`;

  let rawCohorts: unknown;
  let cohortsEndpoint: string;

  // Try /api/projects/ first (works on current PostHog versions)
  try {
    rawCohorts = await rawFetch(projectsPath);
    cohortsEndpoint = projectsPath;
    console.log("  ✓ /api/projects/ endpoint works");
  } catch {
    rawCohorts = await rawFetch(environmentsPath);
    cohortsEndpoint = environmentsPath;
    console.log("  ✓ /api/environments/ endpoint works");
  }

  // Also test the other endpoint to see if the client's endpoint works
  subsection("Client endpoint check");
  const clientCohorts = await client.listCohorts();
  if (!clientCohorts.ok) {
    console.log("  ⚠ client.listCohorts() FAILED (uses /api/environments/)");
    console.log(`    Error: ${clientCohorts.error.message}`);
    console.log(`    Working endpoint: ${cohortsEndpoint}`);
    console.log("    → client.ts needs to use /api/projects/ for cohorts");
  } else {
    console.log(`  ✓ client.listCohorts() returned ${clientCohorts.value.length} cohort(s)`);
  }

  subsection("Raw API response");
  const cohortListParse = listResponseSchema(PostHogCohortApiSchema).safeParse(rawCohorts);

  if (cohortListParse.success) {
    console.log("  ✓ Raw response matches Zod cohort list schema");
  } else {
    console.log("  ✗ Zod validation errors:");
    for (const issue of cohortListParse.error.issues) {
      console.log(`    ${issue.path.join(".")}: ${issue.message}`);
    }
  }

  const rawCohortList = rawCohorts as { results?: unknown[] };
  if (!rawCohortList.results?.length) {
    console.log("\n  No cohorts found — cannot compare fields.");
    process.exit(0);
  }

  const sampleCohort = rawCohortList.results[0] as Record<string, unknown>;
  console.log(`\n  Sample cohort (id=${sampleCohort.id}, name="${sampleCohort.name}"):`);
  compareFields("Cohort", TS_COHORT_FIELDS, sampleCohort);

  // ── Members / Persons ───────────────────────────────────────────────────

  section("COHORT MEMBERS (PERSONS)");

  const cohortId = String(sampleCohort.id);

  subsection("Client getCohortMembers()");
  const clientMembers = await client.getCohortMembers(cohortId);
  if (!clientMembers.ok) {
    console.log(`  ⚠ client.getCohortMembers() FAILED: ${clientMembers.error.message}`);
  } else {
    console.log(`  ✓ getCohortMembers() returned ${clientMembers.value.results.length} member(s)`);
  }

  subsection("Raw API response");
  const rawMembersPath = `/api/projects/${projectId}/cohorts/${cohortId}/persons?limit=100&offset=0`;
  const rawMembers = await rawFetch(rawMembersPath);
  const memberListParse = listResponseSchema(PostHogPersonApiSchema).safeParse(rawMembers);

  if (memberListParse.success) {
    console.log("  ✓ Raw response matches Zod person list schema");
  } else {
    console.log("  ✗ Zod validation errors:");
    for (const issue of memberListParse.error.issues) {
      console.log(`    ${issue.path.join(".")}: ${issue.message}`);
    }
  }

  const rawMemberList = rawMembers as { results?: unknown[] };
  if (!rawMemberList.results?.length) {
    console.log("\n  No members returned for this cohort.");
    process.exit(0);
  }

  const sampleMember = rawMemberList.results[0] as Record<string, unknown>;
  console.log(`\n  Sample person (id=${sampleMember.id}, uuid="${sampleMember.uuid}"):`);
  compareFields("Member", TS_MEMBER_FIELDS, sampleMember);
  checkNamingMismatches(sampleMember);

  // ── Recommendations ─────────────────────────────────────────────────────

  section("RECOMMENDATIONS");
  console.log(`
  Based on the comparison above, consider updating:

  1. client.ts:
     - listCohorts() uses /api/environments/ which 404s — switch to /api/projects/
     - Add Zod validation at line 42 instead of 'as T' type assertion

  2. PostHogCohort (types.ts):
     - 'id' can stay 'number' (API returns number for cohorts)
     - Make 'name' required (not optional) — API always returns it
     - Add fields used downstream: is_calculating, is_static, count, created_at

  3. PostHogMember (types.ts):
     - Rename 'distinct_id' → 'distinct_ids' (string[]) to match API
     - Remove top-level 'email' — access via properties.email instead
     - 'id' is a string (UUID), not a number
     - Add: uuid, created_at, is_identified, distinct_ids, name
`);
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

import { http, HttpResponse } from "msw";
import { server } from "../../../__tests__/mocks/server";
import { createPostHogClient } from "./client";

describe("posthog client", () => {
  const client = createPostHogClient({
    instanceUrl: "https://us.posthog.com",
    apiKey: "phx_test",
    projectApiKey: "phc_test",
    projectId: "123"
  });

  it("validates connection", async () => {
    server.use(
      http.get("https://us.posthog.com/api/projects/:projectId/cohorts", () => {
        return HttpResponse.json({ results: [] });
      })
    );

    const result = await client.validateConnection({
      instanceUrl: "https://us.posthog.com",
      apiKey: "phx_test",
      projectApiKey: "phc_test",
      projectId: "123"
    });

    expect(result.ok).toBe(true);
  });

  it("lists cohorts", async () => {
    server.use(
      http.get("https://us.posthog.com/api/projects/:projectId/cohorts", () => {
        return HttpResponse.json({
          results: [{ id: 1, name: "A", count: 10, is_static: true, is_calculating: false, created_at: "2024-01-01" }]
        });
      })
    );

    const result = await client.listCohorts();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0]?.id).toBe(1);
    }
  });

  it("iterates cohort members across pages using offset-based pagination", async () => {
    server.use(
      http.get("https://us.posthog.com/api/projects/:projectId/cohorts/:cohortId/persons", ({ request }) => {
        const url = new URL(request.url);
        const offset = url.searchParams.get("offset");

        if (offset === "0" || offset === null) {
          return HttpResponse.json({
            results: [{ distinct_ids: ["d1"], properties: { email: "a@b.com" } }],
            next: "https://us.posthog.com/api/projects/123/cohorts/abc/persons?limit=100&offset=100"
          });
        }

        return HttpResponse.json({
          results: [{ distinct_ids: ["d2"], properties: { email: "c@d.com" } }],
          next: null
        });
      })
    );

    const collected: string[] = [];

    for await (const item of client.getAllCohortMembers("abc")) {
      expect(item.ok).toBe(true);
      if (item.ok && item.value.distinct_ids?.[0]) {
        collected.push(item.value.distinct_ids[0]);
      }
    }

    expect(collected).toEqual(["d1", "d2"]);
  });

  it("captures a single event using ingest host", async () => {
    server.use(
      http.post("https://us.i.posthog.com/capture", async ({ request }) => {
        const payload = await request.json();
        expect(payload).toMatchObject({ event: "email_sent", distinct_id: "u1" });
        return HttpResponse.json({ status: 1 });
      })
    );

    const result = await client.capture({
      event: "email_sent",
      distinctId: "u1",
      properties: { email: "a@example.com" }
    });

    expect(result.ok).toBe(true);
  });

  it("captures batched events", async () => {
    server.use(
      http.post("https://us.i.posthog.com/batch", async ({ request }) => {
        const payload = await request.json();
        expect(payload).toMatchObject({
          batch: [
            { event: "email_sent", distinct_id: "u1" },
            { event: "email_sent", distinct_id: "u2" }
          ]
        });
        return HttpResponse.json({ status: 1 });
      })
    );

    const result = await client.captureBatch({
      events: [
        { event: "email_sent", distinctId: "u1" },
        { event: "email_sent", distinctId: "u2" }
      ]
    });

    expect(result.ok).toBe(true);
  });
});

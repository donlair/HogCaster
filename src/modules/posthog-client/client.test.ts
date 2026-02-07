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
      http.get("https://us.posthog.com/api/environments/:projectId/cohorts", () => {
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
      http.get("https://us.posthog.com/api/environments/:projectId/cohorts", () => {
        return HttpResponse.json({
          results: [{ id: "a", name: "A" }]
        });
      })
    );

    const result = await client.listCohorts();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(1);
      expect(result.value[0]?.id).toBe("a");
    }
  });

  it("iterates cohort members across pages", async () => {
    server.use(
      http.get("https://us.posthog.com/api/projects/:projectId/cohorts/:cohortId/persons", ({ request }) => {
        const url = new URL(request.url);
        const page = url.searchParams.get("page");

        if (page === "1") {
          return HttpResponse.json({
            results: [{ distinct_id: "d1" }],
            next: "https://us.posthog.com/api/projects/123/cohorts/abc/persons?page=2"
          });
        }

        return HttpResponse.json({
          results: [{ distinct_id: "d2" }],
          next: null
        });
      })
    );

    const collected: string[] = [];

    for await (const item of client.getAllCohortMembers("abc")) {
      expect(item.ok).toBe(true);
      if (item.ok && item.value.distinct_id) {
        collected.push(item.value.distinct_id);
      }
    }

    expect(collected).toEqual(["d1", "d2"]);
  });
});

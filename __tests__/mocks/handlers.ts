import { http, HttpResponse } from "msw";

export const handlers = [
  http.get("https://us.posthog.com/api/environments/:projectId/cohorts", () => {
    return HttpResponse.json({ results: [] });
  }),
  http.get("https://api.resend.com/domains", () => {
    return HttpResponse.json({ data: [] });
  })
];

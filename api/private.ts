import { appHandler } from "../src/routes";

function isPrivatePath(pathname: string): boolean {
  return (
    pathname === "/api/connections" ||
    pathname.startsWith("/api/connections/") ||
    pathname === "/api/subscriptions" ||
    pathname.startsWith("/api/subscriptions/") ||
    pathname === "/api/cohorts" ||
    pathname.startsWith("/api/cohorts/") ||
    pathname === "/api/broadcasts" ||
    pathname.startsWith("/api/broadcasts/")
  );
}

export default {
  async fetch(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (!isPrivatePath(pathname)) {
      return new Response("Not Found", { status: 404 });
    }

    return appHandler(request);
  }
};

import { appHandler } from "../src/routes";

function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/api/health" ||
    pathname.startsWith("/api/auth/") ||
    pathname === "/api/webhooks/resend" ||
    pathname.startsWith("/unsubscribe/") ||
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/setup" ||
    pathname === "/settings" ||
    pathname === "/broadcasts" ||
    pathname === "/broadcasts/new" ||
    /^\/broadcasts\/[^/]+$/.test(pathname) ||
    /^\/broadcasts\/[^/]+\/edit$/.test(pathname) ||
    pathname === "/subscriptions"
  );
}

export default {
  async fetch(request: Request): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (!isPublicPath(pathname)) {
      return new Response("Not Found", { status: 404 });
    }

    return appHandler(request);
  }
};

import { renderBroadcastDetailPage } from "@/pages/broadcasts/detail";
import { renderBroadcastEditPage } from "@/pages/broadcasts/edit";
import { renderBroadcastListPage } from "@/pages/broadcasts/list";
import { renderBroadcastNewPage } from "@/pages/broadcasts/new";
import { renderLayout } from "@/pages/layout";
import { renderLoginPage } from "@/pages/login";
import { renderSettingsPage } from "@/pages/settings";
import { renderSetupPage } from "@/pages/setup";
import { renderSignupPage } from "@/pages/signup";
import { renderSubscriptionsPage } from "@/pages/subscriptions";

function html(content: string): Response {
  return new Response(content, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
}

function toPage(title: string, content: string, request: Request): Response {
  const fullPage = request.headers.get("HX-Request") !== "true";
  return html(renderLayout({ title, content, fullPage }));
}

export function createPageHandlers() {
  return {
    login: (request: Request): Response => toPage("Login", renderLoginPage(), request),
    signup: (request: Request): Response => toPage("Signup", renderSignupPage(), request),
    setup: (request: Request): Response => toPage("Setup", renderSetupPage(), request),
    settings: (request: Request): Response => toPage("Settings", renderSettingsPage(), request),
    broadcasts: (request: Request): Response => toPage("Broadcasts", renderBroadcastListPage(), request),
    broadcastNew: (request: Request): Response => toPage("New Broadcast", renderBroadcastNewPage(), request),
    broadcastDetail: (request: Request, id: string): Response =>
      toPage(`Broadcast ${id}`, renderBroadcastDetailPage(id), request),
    broadcastEdit: (request: Request, id: string): Response =>
      toPage(`Edit ${id}`, renderBroadcastEditPage(id), request),
    subscriptions: (request: Request): Response =>
      toPage("Subscriptions", renderSubscriptionsPage(), request)
  };
}

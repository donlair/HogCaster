import { renderBroadcastDetailPage } from "../../pages/broadcasts/detail";
import { renderBroadcastEditPage } from "../../pages/broadcasts/edit";
import { renderBroadcastListPage } from "../../pages/broadcasts/list";
import { renderBroadcastNewPage } from "../../pages/broadcasts/new";
import { renderLayout } from "../../pages/layout";
import { renderLoginPage } from "../../pages/login";
import { renderSettingsPage } from "../../pages/settings";
import { renderSetupPage } from "../../pages/setup";
import { renderSignupPage } from "../../pages/signup";
import { renderSubscriptionsPage } from "../../pages/subscriptions";

function html(content: string): Response {
  return new Response(content, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" }
  });
}

function toPage(title: string, content: string, request: Request, isLoggedIn?: boolean): Response {
  const fullPage = request.headers.get("HX-Request") !== "true";
  return html(renderLayout({ title, content, fullPage, isLoggedIn }));
}

export function createPageHandlers() {
  return {
    login: (request: Request): Response => toPage("Login", renderLoginPage(), request, false),
    signup: (request: Request): Response => toPage("Signup", renderSignupPage(), request, false),
    setup: (request: Request, isLoggedIn: boolean): Response =>
      toPage("Setup", renderSetupPage(), request, isLoggedIn),
    settings: (request: Request, isLoggedIn: boolean): Response =>
      toPage("Settings", renderSettingsPage(), request, isLoggedIn),
    broadcasts: (request: Request, isLoggedIn: boolean): Response =>
      toPage("Broadcasts", renderBroadcastListPage(), request, isLoggedIn),
    broadcastNew: (request: Request, isLoggedIn: boolean): Response =>
      toPage("New Broadcast", renderBroadcastNewPage(), request, isLoggedIn),
    broadcastDetail: (request: Request, id: string, isLoggedIn: boolean): Response =>
      toPage(`Broadcast ${id}`, renderBroadcastDetailPage(id), request, isLoggedIn),
    broadcastEdit: (request: Request, id: string, isLoggedIn: boolean): Response =>
      toPage(`Edit ${id}`, renderBroadcastEditPage(id), request, isLoggedIn),
    subscriptions: (request: Request, isLoggedIn: boolean): Response =>
      toPage("Subscriptions", renderSubscriptionsPage(), request, isLoggedIn)
  };
}

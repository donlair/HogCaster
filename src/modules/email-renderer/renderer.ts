import { marked } from "marked";
import type { RenderBroadcast, RenderedEmail, RenderRecipient } from "./types";

const VARIABLE_REGEX = /\{\{\s*([a-zA-Z0-9_.$-]+)\s*\}\}/g;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/on\w+\s*=\s*"[^"]*"/gi, "");
}

export function markdownToHtml(markdown: string): string {
  const rendered = marked.parse(markdown, { async: false }) as string;
  return sanitizeHtml(rendered);
}

export function renderTemplate(
  template: string,
  variables: Record<string, string | number | boolean | null | undefined>,
  options?: { escapeValues?: boolean }
): string {
  const escapeValues = options?.escapeValues ?? true;

  return template.replace(VARIABLE_REGEX, (_match, key: string) => {
    const raw = variables[key];
    const value = raw == null ? "" : String(raw);
    return escapeValues ? escapeHtml(value) : value;
  });
}

export function wrapEmailHtml(bodyHtml: string, options?: { unsubscribeUrl?: string; preheader?: string }): string {
  const preheader = options?.preheader ? `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(options.preheader)}</div>` : "";
  const footer = options?.unsubscribeUrl
    ? `<p style="font-size:12px;color:#666">To unsubscribe, <a href="${escapeHtml(options.unsubscribeUrl)}">click here</a>.</p>`
    : "";

  return [
    "<!doctype html>",
    '<html><body style="margin:0;padding:0;background:#f5f7fb">',
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">',
    '<table role="presentation" width="600" cellspacing="0" cellpadding="24" style="background:#ffffff;font-family:Arial,sans-serif">',
    `<tr><td>${preheader}${bodyHtml}${footer}</td></tr>`,
    "</table>",
    "</td></tr></table>",
    "</body></html>"
  ].join("");
}

export function extractVariables(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(VARIABLE_REGEX)) {
    const name = match[1];
    if (name) {
      names.add(name);
    }
  }
  return [...names];
}

export function validateVariables(
  template: string,
  availableVars: Record<string, unknown>
): { valid: boolean; missing: string[] } {
  const missing = extractVariables(template).filter((name) => !(name in availableVars));
  return { valid: missing.length === 0, missing };
}

export function renderEmail(broadcast: RenderBroadcast, recipient: RenderRecipient): RenderedEmail {
  const bodySource = broadcast.bodyHtml ?? markdownToHtml(broadcast.bodyMarkdown ?? "");
  const bodyHtml = renderTemplate(bodySource, recipient.variables, { escapeValues: true });

  return {
    subject: renderTemplate(broadcast.subject, recipient.variables, { escapeValues: false }),
    preheader: broadcast.preheader
      ? renderTemplate(broadcast.preheader, recipient.variables, { escapeValues: false })
      : undefined,
    html: wrapEmailHtml(bodyHtml, {
      preheader: broadcast.preheader,
      unsubscribeUrl: recipient.unsubscribeUrl
    })
  };
}

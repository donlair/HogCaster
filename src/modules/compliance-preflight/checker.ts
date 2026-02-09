import type { SupabaseClient } from "@supabase/supabase-js";
import { T } from "@/lib/db-schema";
import { err, ok, type ModuleError, type Result } from "@/lib/result";
import { createResendClient } from "@/modules/resend-client";
import type { SecretProvider } from "@/modules/secrets";
import type { ComplianceCheck, CompliancePreflight, CompliancePreflightReport } from "./types";

function asError(code: string, message: string, context?: Record<string, unknown>): ModuleError {
  return { code, message, context };
}

interface BroadcastRow {
  id: string;
  subject: string | null;
  body_markdown: string | null;
  from_email: string | null;
  from_name: string | null;
  reply_to: string | null;
}

interface ResendConnectionRow {
  api_key_secret_id: string;
  from_email: string;
  from_name: string | null;
}

function extractEmailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at <= 0 || at >= email.length - 1) {
    return null;
  }
  return email.slice(at + 1).toLowerCase();
}

function isVerifiedDomain(domain: unknown, expectedDomain: string): boolean {
  if (!domain || typeof domain !== "object") {
    return false;
  }

  const row = domain as Record<string, unknown>;
  const name = typeof row.name === "string" ? row.name.toLowerCase() : "";
  if (name !== expectedDomain) {
    return false;
  }

  const status = typeof row.status === "string" ? row.status.toLowerCase() : "";
  return status === "verified" || status === "valid" || status === "active";
}

export function createCompliancePreflight(deps: {
  db: SupabaseClient;
  secretProvider: SecretProvider;
  appUrl?: string;
}): CompliancePreflight {
  return {
    async run(broadcastId: string): Promise<Result<CompliancePreflightReport, ModuleError>> {
      const checks: ComplianceCheck[] = [];

      const broadcastResult = await deps.db
        .from(T.BROADCASTS)
        .select("id,subject,body_markdown,from_email,from_name,reply_to")
        .eq("id", broadcastId)
        .single();
      if (broadcastResult.error || !broadcastResult.data) {
        return err(asError("NOT_FOUND", "Broadcast not found", { broadcastId }));
      }
      const broadcast = broadcastResult.data as BroadcastRow;

      const resendResult = await deps.db
        .from(T.RESEND_CONNECTIONS)
        .select("api_key_secret_id,from_email,from_name")
        .eq("singleton", true)
        .maybeSingle();
      if (resendResult.error) {
        return err(
          asError("DATABASE_ERROR", "Failed to load Resend connection", {
            error: resendResult.error.message
          })
        );
      }

      const resendConnection = resendResult.data as ResendConnectionRow | null;
      if (!resendConnection) {
        checks.push({
          code: "MISSING_RESEND_CONNECTION",
          message: "Connect a Resend account before sending."
        });
      }

      const senderEmail = (broadcast.from_email ?? "").trim() || (resendConnection?.from_email ?? "").trim();
      if (!senderEmail) {
        checks.push({
          code: "MISSING_SENDER_EMAIL",
          message: "A sender email is required on the broadcast or Resend connection."
        });
      }

      if (!broadcast.subject || broadcast.subject.trim().length === 0) {
        checks.push({
          code: "MISSING_SUBJECT",
          message: "Broadcast subject is required."
        });
      }

      if (!broadcast.body_markdown || broadcast.body_markdown.trim().length === 0) {
        checks.push({
          code: "MISSING_BODY",
          message: "Broadcast body is required."
        });
      }

      if (!(broadcast.from_name ?? "").trim()) {
        checks.push({
          code: "MISSING_FROM_NAME",
          message: "Sender name is required for compliance and trust."
        });
      }

      if (senderEmail && !extractEmailDomain(senderEmail)) {
        checks.push({
          code: "INVALID_FROM_EMAIL",
          message: "Sender email must be a valid address."
        });
      }

      const unsubscribeBase = deps.appUrl ? deps.appUrl.replace(/\/$/, "") : "";
      if (!unsubscribeBase) {
        checks.push({
          code: "MISSING_APP_URL",
          message: "APP_URL is required to construct unsubscribe links."
        });
      }

      if (!broadcast.reply_to || !broadcast.reply_to.includes("@")) {
        checks.push({
          code: "MISSING_REPLY_TO",
          message: "Reply-to email is required for compliance handling."
        });
      }

      if (!resendConnection) {
        return ok({ passed: checks.length === 0, checks });
      }

      const secretResult = await deps.secretProvider.readSecret(resendConnection.api_key_secret_id);
      if (!secretResult.ok) {
        return err(
          asError("SECRET_READ_FAILED", "Failed to load Resend API key for preflight", {
            error: secretResult.error.message
          })
        );
      }

      const domain = senderEmail ? extractEmailDomain(senderEmail) : null;
      if (!domain) {
        return ok({ passed: checks.length === 0, checks });
      }

      const resendClient = createResendClient({ apiKey: secretResult.value });
      const domainsResult = await resendClient.listDomains();
      if (!domainsResult.ok) {
        return err(
          asError("RESEND_VALIDATION_FAILED", "Failed to validate Resend sender domain", {
            error: domainsResult.error.message
          })
        );
      }

      const hasVerifiedDomain = domainsResult.value.some((item) => isVerifiedDomain(item, domain));
      if (!hasVerifiedDomain) {
        checks.push({
          code: "UNVERIFIED_SENDER_DOMAIN",
          message: `Sender domain ${domain} is not verified in Resend.`
        });
      }

      return ok({ passed: checks.length === 0, checks });
    }
  };
}


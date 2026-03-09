/**
 * Generate a Supabase-compatible JWT for the hogcaster_webhook role.
 *
 * Usage:
 *   SUPABASE_JWT_SECRET=<your-jwt-secret> pnpm exec tsx scripts/generate-webhook-jwt.ts
 *
 * The generated token should be stored as SUPABASE_WEBHOOK_KEY in production.
 */

import crypto from "node:crypto";
import { getEnv } from "../src/lib/config";

function base64url(input: Buffer): string {
  return input.toString("base64url");
}

function encodeSegment(obj: Record<string, unknown>): string {
  return base64url(Buffer.from(JSON.stringify(obj)));
}

const env = getEnv();
const secret = env.SUPABASE_JWT_SECRET;
if (!secret) {
  console.error("Error: SUPABASE_JWT_SECRET environment variable is required.");
  process.exit(1);
}

const now = Math.floor(Date.now() / 1000);
const expiryDays = env.JWT_EXPIRY_DAYS;
const expirySecs = expiryDays * 24 * 60 * 60;

const header = { alg: "HS256", typ: "JWT" };
const payload = {
  role: "hogcaster_webhook",
  sub: "hogcaster-webhook",
  aud: "authenticated",
  iss: "supabase",
  iat: now,
  nbf: now,
  exp: now + expirySecs,
};

const headerEncoded = encodeSegment(header);
const payloadEncoded = encodeSegment(payload);
const signingInput = `${headerEncoded}.${payloadEncoded}`;

const signature = base64url(
  crypto.createHmac("sha256", secret).update(signingInput).digest()
);

const jwt = `${signingInput}.${signature}`;

console.log(`Generated hogcaster_webhook JWT (${expiryDays}-day expiry):`);
console.log();
console.log(jwt);
console.log();
console.log("Set this as SUPABASE_WEBHOOK_KEY in your environment.");
console.log();
console.log("Rotation: re-run this script before expiry and update SUPABASE_WEBHOOK_KEY.");
console.log("Set JWT_EXPIRY_DAYS to customize expiry (default: 365).");

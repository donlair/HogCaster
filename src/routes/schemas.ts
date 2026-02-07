import { z } from "zod";

export const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8)
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
});

export const resetPasswordSchema = z.object({
  email: z.string().email()
});

export const posthogConnectionSchema = z.object({
  instanceUrl: z.string().url(),
  apiKey: z.string().min(1),
  projectApiKey: z.string().min(1),
  projectId: z.string().min(1)
});

export const resendConnectionSchema = z.object({
  apiKey: z.string().min(1),
  fromEmail: z.string().email(),
  fromName: z.string().optional()
});

export const createBroadcastSchema = z.object({
  name: z.string().min(1),
  subject: z.string().min(1),
  bodyMarkdown: z.string().min(1),
  cohortId: z.string().min(1),
  fromEmail: z.string().email().optional(),
  fromName: z.string().optional(),
  replyTo: z.string().email().optional()
});

export const updateBroadcastSchema = z.object({
  name: z.string().min(1).optional(),
  subject: z.string().min(1).optional(),
  bodyMarkdown: z.string().min(1).optional(),
  fromEmail: z.string().email().optional(),
  fromName: z.string().optional(),
  replyTo: z.string().email().optional()
});

export const updateSubscriptionSchema = z.object({
  status: z.enum(["subscribed", "unsubscribed", "bounced", "soft_bounced", "complained"])
});

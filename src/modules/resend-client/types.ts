import type { ModuleError, Result } from "../../lib/result";

export interface ResendConnectionInput {
  apiKey: string;
}

export interface ResendSendInput {
  from: string;
  to: string | string[];
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  tags?: Array<{ name: string; value: string }>;
}

export interface ResendBatchSendInput {
  emails: ResendSendInput[];
  idempotencyKey?: string;
}

export interface ResendClient {
  validateConnection(input: ResendConnectionInput): Promise<Result<{ ok: true }, ModuleError>>;
  listDomains(): Promise<Result<unknown[], ModuleError>>;
  send(input: ResendSendInput): Promise<Result<{ id: string }, ModuleError>>;
  sendBatch(input: ResendBatchSendInput): Promise<Result<{ data: Array<{ id: string }> }, ModuleError>>;
}

import { F, T } from "../../src/lib/db-schema";
import { processBroadcastBatch } from "../../src/inngest/functions/send-batch";

type SendStatus =
  | "pending"
  | "processing"
  | "sent"
  | "failed"
  | "delivered"
  | "bounced"
  | "complained"
  | "skipped";

interface SendRow {
  id: string;
  recipient_email: string;
  posthog_distinct_id: string | null;
  status: SendStatus;
  claimed_at: string | null;
  resend_email_id: string | null;
  sent_at: string | null;
  failed_at: string | null;
  error: string | null;
}

interface HarnessConfig {
  totalSends: number;
  workers: number;
  claimLimit: number;
  failureRate: number;
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadConfig(): HarnessConfig {
  return {
    totalSends: Math.max(1, Math.floor(envNumber("LOAD_TOTAL_SENDS", 50_000))),
    workers: Math.max(1, Math.floor(envNumber("LOAD_WORKERS", 10))),
    claimLimit: Math.max(1, Math.min(100, Math.floor(envNumber("LOAD_CLAIM_LIMIT", 100)))),
    failureRate: Math.max(0, Math.min(1, envNumber("LOAD_FAILURE_RATE", 0)))
  };
}

function isoNow(): string {
  return new Date().toISOString();
}

class InMemoryLoadDb {
  private readonly sends: SendRow[];
  private readonly broadcastId = "broadcast-load";
  private sentCounter = 0;

  constructor(totalSends: number) {
    this.sends = Array.from({ length: totalSends }, (_, index) => ({
      id: `send_${index + 1}`,
      recipient_email: `user${index + 1}@example.com`,
      posthog_distinct_id: null,
      status: "pending",
      claimed_at: null,
      resend_email_id: null,
      sent_at: null,
      failed_at: null,
      error: null
    }));
  }

  private claim(limit: number): Array<{ id: string; recipient_email: string; posthog_distinct_id: string | null }> {
    const claimed = this.sends.filter((row) => row.status === "pending").slice(0, limit);
    const now = isoNow();

    for (const row of claimed) {
      row.status = "processing";
      row.claimed_at = now;
    }

    return claimed.map((row) => ({
      id: row.id,
      recipient_email: row.recipient_email,
      posthog_distinct_id: row.posthog_distinct_id
    }));
  }

  private countByStatus(status: "pending" | "processing"): number {
    return this.sends.filter((row) => row.status === status).length;
  }

  private patchMany(ids: string[], patch: Record<string, unknown>): void {
    const idSet = new Set(ids);
    for (const row of this.sends) {
      if (!idSet.has(row.id)) continue;
      Object.assign(row, patch);
    }
  }

  private patchOne(id: string, patch: Record<string, unknown>): void {
    const row = this.sends.find((item) => item.id === id);
    if (!row) return;
    Object.assign(row, patch);
    if (patch.status === "sent") {
      this.sentCounter += 1;
    }
  }

  getMetrics() {
    const pending = this.countByStatus("pending");
    const processing = this.countByStatus("processing");
    const sent = this.sends.filter((row) => row.status === "sent").length;
    const failed = this.sends.filter((row) => row.status === "failed").length;
    return { pending, processing, sent, failed };
  }

  getClient() {
    return {
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name !== F.CLAIM_PENDING_BROADCAST_SENDS) {
          return { data: null, error: { message: `Unknown rpc: ${name}` } };
        }
        const limit = Number(args.p_limit ?? 100);
        return { data: this.claim(limit), error: null };
      },
      from: (table: string) => {
        if (table === T.BROADCASTS) {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: this.broadcastId,
                    subject: "Load Test Broadcast",
                    body_markdown: "Hello {{email}}",
                    body_html: null,
                    from_email: "noreply@example.com",
                    from_name: "Load Test",
                    reply_to: "support@example.com",
                    status: "sending"
                  },
                  error: null
                })
              })
            }),
            update: () => ({
              eq: () => ({
                eq: async () => ({ error: null })
              })
            })
          };
        }

        if (table === T.BROADCAST_SENDS) {
          return {
            select: () => ({
              eq: () => ({
                eq: async (_column: string, status: "pending" | "processing") => ({
                  count: this.countByStatus(status),
                  error: null
                })
              })
            }),
            update: (patch: Record<string, unknown>) => ({
              in: async (_column: string, ids: string[]) => {
                this.patchMany(ids, patch);
                return { error: null };
              },
              eq: async (_column: string, id: string) => {
                this.patchOne(id, patch);
                return { error: null };
              }
            })
          };
        }

        throw new Error(`Unexpected table: ${table}`);
      }
    };
  }
}

async function main(): Promise<void> {
  const config = loadConfig();

  const db = new InMemoryLoadDb(config.totalSends);
  const dbClient = db.getClient();

  let resendBatchCounter = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (!String(_url).endsWith("/emails/batch")) {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }

    if (Math.random() < config.failureRate) {
      return new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "1" }
      });
    }

    const body = JSON.parse(String(init?.body ?? "{}")) as { emails?: unknown[] };
    const size = Array.isArray(body.emails) ? body.emails.length : 0;
    const ids = Array.from({ length: size }, () => {
      resendBatchCounter += 1;
      return { id: `re_${resendBatchCounter}` };
    });

    return new Response(JSON.stringify({ data: ids }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  }) as typeof fetch;

  const startedAt = Date.now();
  let retries = 0;

  const workers = Array.from({ length: config.workers }, (_, workerIndex) =>
    (async () => {
      let batchIndex = 0;
      while (true) {
        batchIndex += 1;
        try {
          const result = await processBroadcastBatch(
            {
              db: dbClient as never,
              appUrl: "http://localhost:3000",
              loadResendConnection: async () => ({
                apiKey: "rk_test",
                fromEmail: "noreply@example.com",
                fromName: "Load Test"
              })
            },
            {
              broadcastId: "broadcast-load",
              runKey: "load",
              batchIndex: workerIndex * 1_000_000 + batchIndex,
              claimLimit: config.claimLimit
            }
          );

          if (result.claimed === 0) {
            return;
          }
        } catch {
          retries += 1;
        }
      }
    })()
  );

  await Promise.all(workers);
  const durationMs = Date.now() - startedAt;
  globalThis.fetch = originalFetch;

  const metrics = db.getMetrics();
  const totalProcessed = metrics.sent + metrics.failed;
  const sendsPerSecond = durationMs > 0 ? (metrics.sent / durationMs) * 1000 : 0;

  console.log("Load Harness Results");
  console.log("--------------------");
  console.log(`total_sends_target=${config.totalSends}`);
  console.log(`workers=${config.workers}`);
  console.log(`claim_limit=${config.claimLimit}`);
  console.log(`failure_rate=${config.failureRate}`);
  console.log(`duration_ms=${durationMs}`);
  console.log(`sent=${metrics.sent}`);
  console.log(`failed=${metrics.failed}`);
  console.log(`pending=${metrics.pending}`);
  console.log(`processing=${metrics.processing}`);
  console.log(`processed=${totalProcessed}`);
  console.log(`transient_retries=${retries}`);
  console.log(`throughput_sends_per_sec=${sendsPerSecond.toFixed(2)}`);
}

await main();

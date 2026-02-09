import fs from "node:fs";
import path from "node:path";

const migrationsDir = path.resolve(process.cwd(), "supabase/migrations");

function readMigration(fileName: string): string {
  return fs.readFileSync(path.join(migrationsDir, fileName), "utf-8");
}

describe("schema migrations", () => {
  it("uses a single consolidated migration file", () => {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    expect(files).toEqual(["20260210000001_initial_schema.sql"]);
  });

  const sql = readMigration("20260210000001_initial_schema.sql");

  it("creates all hogcaster_ prefixed tables", () => {
    const tables = [
      "hogcaster_admin_config",
      "hogcaster_app_secrets",
      "hogcaster_posthog_connections",
      "hogcaster_resend_connections",
      "hogcaster_subscriptions",
      "hogcaster_broadcasts",
      "hogcaster_broadcast_runs",
      "hogcaster_broadcast_sends",
      "hogcaster_webhook_events",
      "hogcaster_soft_bounces",
    ];
    for (const table of tables) {
      expect(sql).toContain(`CREATE TABLE ${table}`);
    }
  });

  it("includes orchestration primitives", () => {
    expect(sql).toContain("hogcaster_claim_pending_broadcast_sends");
    expect(sql).toContain("hogcaster_update_sent_broadcast_sends");
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("uq_broadcast_sends_recipient_per_broadcast");
  });

  it("includes vault wrapper functions", () => {
    expect(sql).toContain("hogcaster_vault_create_secret");
    expect(sql).toContain("hogcaster_vault_read_secret");
    expect(sql).toContain("hogcaster_vault_update_secret");
  });

  it("enables RLS with admin and service policies", () => {
    expect(sql).toContain(
      "ALTER TABLE hogcaster_app_secrets ENABLE ROW LEVEL SECURITY"
    );
    expect(sql).toContain("CREATE POLICY broadcasts_admin");
    expect(sql).toContain("CREATE POLICY webhook_events_service");
  });

  it("creates webhook role with scoped permissions", () => {
    expect(sql).toContain("CREATE ROLE hogcaster_webhook");
    expect(sql).toContain("GRANT hogcaster_webhook TO authenticator");
    expect(sql).toContain(
      "GRANT INSERT, SELECT ON hogcaster_webhook_events TO hogcaster_webhook"
    );
    expect(sql).toContain(
      "GRANT SELECT, UPDATE ON hogcaster_broadcast_sends TO hogcaster_webhook"
    );
    expect(sql).toContain(
      "GRANT SELECT ON hogcaster_broadcasts TO hogcaster_webhook"
    );
  });
});

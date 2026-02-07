import fs from "node:fs";
import path from "node:path";

const migrationsDir = path.resolve(process.cwd(), "supabase/migrations");

function readMigration(fileName: string): string {
  return fs.readFileSync(path.join(migrationsDir, fileName), "utf-8");
}

describe("schema migrations", () => {
  it("uses split migration files in order", () => {
    const files = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql"))
      .sort();

    expect(files).toEqual([
      "20260204000001_core_tables.sql",
      "20260204000002_secrets.sql",
      "20260204000003_constraints_indexes.sql",
      "20260204000004_functions_triggers.sql",
      "20260204000005_rls_policies.sql",
      "20260207000001_update_sent_broadcast_sends.sql"
    ]);
  });

  it("includes 1M+ orchestration primitives", () => {
    const core = readMigration("20260204000001_core_tables.sql");
    const constraints = readMigration("20260204000003_constraints_indexes.sql");
    const functions = readMigration("20260204000004_functions_triggers.sql");

    expect(core).toContain("CREATE TABLE broadcast_runs");
    expect(constraints).toContain("uq_broadcast_sends_recipient_per_broadcast");
    expect(functions).toContain("claim_pending_broadcast_sends");
    expect(functions).toContain("FOR UPDATE SKIP LOCKED");
  });

  it("includes secret metadata and vault wrappers", () => {
    const secrets = readMigration("20260204000002_secrets.sql");

    expect(secrets).toContain("CREATE TABLE app_secrets");
    expect(secrets).toContain("vault_create_secret");
    expect(secrets).toContain("vault_read_secret");
    expect(secrets).toContain("vault_update_secret");
  });

  it("enables RLS with admin and service policies", () => {
    const rls = readMigration("20260204000005_rls_policies.sql");

    expect(rls).toContain("ALTER TABLE app_secrets ENABLE ROW LEVEL SECURITY");
    expect(rls).toContain("CREATE POLICY broadcasts_admin");
    expect(rls).toContain("CREATE POLICY webhook_events_service");
  });
});

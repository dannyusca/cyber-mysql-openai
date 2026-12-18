import { SafeQueryRunner } from "../../src/assistant/safeQuery";

const db: any = {
  executeQuery: async () => [{ name: "orders" }, { name: "users" }, { name: "secrets" }],
};

describe("SafeQueryRunner.check", () => {
  const runner = new SafeQueryRunner(db, { denyTables: ["secrets"], denyColumns: { users: ["password"] }, maxRows: 50 });
  const ok = async (sql: string) => expect(await runner.check(sql)).toBeNull();
  const bad = async (sql: string, m: RegExp) => expect(await runner.check(sql)).toMatch(m);

  it("accepts a plain SELECT", () => ok("SELECT id FROM orders WHERE id = 1"));
  it("accepts joins and CTEs", async () => {
    await ok("SELECT o.id FROM orders o JOIN users u ON u.id=o.user_id");
    await ok("WITH t AS (SELECT id FROM orders) SELECT * FROM t");
  });
  it("rejects writes and multi statements", async () => {
    await bad("DELETE FROM orders WHERE id=1", /SELECT/);
    await bad("SELECT 1; DROP TABLE orders", /SELECT|valid/);
  });
  it("rejects denied/unknown tables", async () => {
    await bad("SELECT * FROM secrets", /not available|does not exist/);
    await bad("SELECT * FROM nope", /does not exist/);
    await bad("SELECT * FROM mysql.user", /System schemas/);
    await bad("SELECT table_name FROM information_schema.columns", /list_tables/);
  });
  it("rejects dangerous syntax", async () => {
    await bad("SELECT sleep(10)", /not allowed/);
    await bad("SELECT * FROM orders INTO OUTFILE '/tmp/x'", /not allowed|valid/);
    await bad("SELECT @@version", /not allowed/);
    await bad("SELECT * FROM orders FOR UPDATE", /not allowed/);
  });
  it("rejects hidden columns and * on tables that have them", async () => {
    await bad("SELECT password FROM users", /not available/);
    await bad("SELECT * FROM users", /hidden or protected columns/);
    await ok("SELECT id, name FROM users");
  });
  it("enforces LIMIT cap", async () => {
    await bad("SELECT id FROM orders LIMIT 1000", /LIMIT 50/);
    await ok("SELECT id FROM orders LIMIT 10");
  });
  it("lets a comment hide nothing", async () => {
    await bad("SELECT id FROM orders /* ok */ WHERE 1=1 AND sleep(3)=0", /not allowed/);
  });
});

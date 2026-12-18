import { analyzeWrite, WriteError } from "../../src/assistant/writes";
import type { WritesConfig } from "../../src/assistant/types";

const cfg: WritesConfig = { enabled: true, allowTables: ["orders"], allowOperations: ["INSERT", "UPDATE", "DELETE"] };
const none = (_t: string, _c: string) => false;
const run = (sql: string, c = cfg, hidden = none) => analyzeWrite(sql, c, hidden);

describe("analyzeWrite", () => {
  it("accepts UPDATE with WHERE and builds a count query", () => {
    const a = run("UPDATE orders SET status='x' WHERE id=3");
    expect(a.operation).toBe("UPDATE");
    expect(a.countSql).toMatch(/COUNT\(\*\)/i);
    expect(a.countSql).toMatch(/WHERE/i);
  });
  it("accepts DELETE with WHERE", () => {
    expect(run("DELETE FROM orders WHERE id=1").operation).toBe("DELETE");
  });
  it("counts INSERT rows", () => {
    expect(run("INSERT INTO orders (a,b) VALUES (1,2),(3,4)").insertRows).toBe(2);
  });
  it.each([
    ["UPDATE orders SET a=1", /WHERE/],
    ["DELETE FROM orders", /WHERE/],
    ["UPDATE users SET a=1 WHERE id=1", /not allowed for changes/],
    ["INSERT INTO orders (a) SELECT a FROM orders", /VALUES/],
    ["INSERT INTO orders (a) VALUES (1) ON DUPLICATE KEY UPDATE a=2", /DUPLICATE/],
    ["DROP TABLE orders", /allowed/],
    ["TRUNCATE orders", /allowed|valid/],
    ["UPDATE orders SET a=1 WHERE id=1; DELETE FROM orders WHERE 1=1", /single|valid/],
    ["UPDATE orders SET a=sleep(5) WHERE id=1", /not allowed/],
    ["DELETE FROM mydb.orders WHERE id=1", /database name|exactly one/],
  ])("rejects %s", (sql, message) => {
    expect(() => run(sql)).toThrow(WriteError);
    expect(() => run(sql)).toThrow(message as RegExp);
  });
  it("respects allowOperations", () => {
    expect(() => run("DELETE FROM orders WHERE id=1", { ...cfg, allowOperations: ["INSERT"] })).toThrow(/allowed/);
  });
  it("blocks hidden columns", () => {
    expect(() => run("UPDATE orders SET secret=1 WHERE id=1", cfg, (_t: string, c: string) => c === "secret")).toThrow(/not available/);
  });
});

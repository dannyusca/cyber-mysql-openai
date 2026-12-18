import { Redactor } from "../../src/assistant/redact";
import { SafeQueryRunner } from "../../src/assistant/safeQuery";

describe("Redactor.isPiiColumn", () => {
  const r = new Redactor();
  it.each(["email", "user_email", "EmailAddress", "telefono", "celular", "password", "api_key", "first_name", "cedula", "ruc", "direccion", "dob"])(
    "flags %s",
    (c) => expect(r.isPiiColumn(c)).toBe(true),
  );
  it.each(["name", "total_amount", "product_name", "structure", "status", "created_at", "quantity", "notification_id"])(
    "does not flag %s",
    (c) => expect(r.isPiiColumn(c)).toBe(false),
  );
  it("honors allowColumns and extra columns", () => {
    const custom = new Redactor({ columns: ["licencia"], allowColumns: ["email_status"] });
    expect(custom.isPiiColumn("licencia_numero")).toBe(true);
    expect(custom.isPiiColumn("email_status")).toBe(false);
  });
});

describe("Redactor.redact", () => {
  const r = new Redactor();
  it("masks values of PII columns", () => {
    const out = r.redact([{ id: 1, email: "juan.perez@gmail.com", telefono: "0991234567", password: "abc123", total: 10.5 }]);
    expect(out[0].email).toBe("j***@g***.com");
    expect(out[0].telefono).toBe("0***67");
    expect(out[0].password).toBe("[REDACTED]");
    expect(out[0]).toMatchObject({ id: 1, total: 10.5 });
  });
  it("masks patterns inside free text, only valid cards", () => {
    const out = r.redact([{ nota: "escribir a ana@mail.com, tarjeta 4111 1111 1111 1111, ref 1234 5678 9012 3456, ip 192.168.1.77" }]);
    expect(out[0].nota).toContain("a***@m***.com");
    expect(out[0].nota).toContain("****-****-****-1111");
    expect(out[0].nota).toContain("1234 5678 9012 3456"); // no pasa Luhn
    expect(out[0].nota).toContain("***.***.***.77");
  });
  it("keeps null, dates and numbers outside PII columns", () => {
    const d = new Date();
    expect(r.redact({ a: null, b: d, c: 5 })).toEqual({ a: null, b: d, c: 5 });
  });
  it("supports custom patterns", () => {
    const custom = new Redactor({ patterns: [{ regex: /\b\d{10}\b/, replace: "[CEDULA]" }] });
    expect(custom.redact({ nota: "cedula 1712345678 ok" }).nota).toBe("cedula [CEDULA] ok");
  });
});

describe("SafeQueryRunner with redaction", () => {
  const db: any = {
    executeQuery: async (sql: string) => {
      if (/information_schema\.tables/.test(sql)) return [{ name: "clients" }];
      if (/information_schema\.columns/.test(sql)) return ["id", "name", "email", "phone"].map((c) => ({ t: "clients", c }));
      return [];
    },
  };
  it("hide mode blocks references and * on tables with PII columns", async () => {
    const runner = new SafeQueryRunner(db, { redact: true });
    expect(await runner.check("SELECT id, name FROM clients")).toBeNull();
    expect(await runner.check("SELECT email FROM clients")).toMatch(/not available/);
    expect(await runner.check("SELECT id FROM clients WHERE phone = '1'")).toMatch(/not available/);
    expect(await runner.check("SELECT * FROM clients")).toMatch(/protected columns/);
    expect(runner.isColumnHidden("clients", "email")).toBe(true);
  });
  it("mask mode allows the queries (values are masked in results)", async () => {
    const runner = new SafeQueryRunner(db, { redact: { mode: "mask" } });
    expect(await runner.check("SELECT email FROM clients")).toBeNull();
    expect(await runner.check("SELECT * FROM clients")).toBeNull();
    expect(runner.isColumnHidden("clients", "email")).toBe(false);
  });
  it("is off by default", async () => {
    const runner = new SafeQueryRunner(db, {});
    expect(await runner.check("SELECT email FROM clients")).toBeNull();
  });
});

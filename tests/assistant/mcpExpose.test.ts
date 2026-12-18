import type { AddressInfo } from "net";
import type { Server } from "http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CyberAgent } from "../../src/assistant/agent";
import { CyberMcpServer } from "../../src/assistant/mcpTransport";

const stubAi: any = { name: "stub", model: () => "m", complete: async () => ({}), describeError: () => null };

function makeAgent(writes?: any) {
  const agent = new CyberAgent({ database: { host: "x", port: 1, user: "u", password: "p", database: "d" }, ai: stubAi, writes });
  const executed: string[] = [];
  const conn = {
    query: async (q: any) => {
      const sql = typeof q === "string" ? q : q.sql;
      executed.push(sql);
      if (/VERSION\(\)/.test(sql)) return [[{ v: "10.11-MariaDB" }]];
      if (/^UPDATE/i.test(sql)) return [{ affectedRows: 1 }];
      return [[{ id: 1 }]];
    },
    beginTransaction: async () => {}, commit: async () => executed.push("COMMIT"), rollback: async () => {}, release: () => {},
  };
  const db = (agent as any).db;
  db.getPool = async () => ({ getConnection: async () => conn });
  db.executeQuery = async (sql: string) => (/information_schema\.tables/.test(sql) ? [{ name: "orders" }] : /COUNT/i.test(sql) ? [{ n: 1 }] : []);
  return { agent, executed };
}

async function connect(server: Server, token?: string, elicit?: (msg: string) => any) {
  const { port } = server.address() as AddressInfo;
  const client = new Client({ name: "t", version: "1" }, { capabilities: elicit ? { elicitation: {} } : {} });
  if (elicit) client.setRequestHandler(ElicitRequestSchema, async (req: any) => elicit(req.params.message));
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), { requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} } }),
  );
  return client;
}

describe("exposed MCP server", () => {
  const servers: Server[] = [];
  afterAll(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

  it("refuses to start without token unless explicitly allowed", async () => {
    const { agent } = makeAgent();
    expect(() => new CyberMcpServer(agent, {}).listen(0, "0.0.0.0")).toThrow(/authToken/);
  });

  it("rejects a bad token and serves read-only tools with a good one", async () => {
    const { agent } = makeAgent({ enabled: true, allowTables: ["orders"] });
    const server = await new CyberMcpServer(agent, { authToken: "s3cret" }).listen(0);
    servers.push(server);
    await expect(connect(server, "wrong")).rejects.toThrow();
    const client = await connect(server, "s3cret");
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["describe_table", "list_tables", "run_query"]); // exposeWrites=false por defecto
    const res: any = await client.callTool({ name: "run_query", arguments: { sql: "SELECT id FROM orders" } });
    expect(res.isError).toBeFalsy();
    const bad: any = await client.callTool({ name: "run_query", arguments: { sql: "DROP TABLE orders" } });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it("with exposeWrites, approval goes through elicitation", async () => {
    const { agent, executed } = makeAgent({ enabled: true, allowTables: ["orders"] });
    const server = await new CyberMcpServer(agent, { authToken: "t", exposeWrites: true }).listen(0);
    servers.push(server);

    // el usuario del cliente rechaza
    let client = await connect(server, "t", () => ({ action: "decline" }));
    let p: any = await client.callTool({ name: "propose_change", arguments: { sql: "UPDATE orders SET a=1 WHERE id=1" } });
    let id = JSON.parse(p.content[0].text).proposal_id;
    let r: any = await client.callTool({ name: "execute_action", arguments: { proposal_id: id } });
    expect(r.isError).toBe(true);
    expect(executed.some((s) => /^UPDATE/.test(s))).toBe(false);
    await client.close();

    // un cliente sin elicitation no puede aprobar nada
    client = await connect(server, "t");
    p = await client.callTool({ name: "propose_change", arguments: { sql: "UPDATE orders SET a=1 WHERE id=1" } });
    id = JSON.parse(p.content[0].text).proposal_id;
    r = await client.callTool({ name: "execute_action", arguments: { proposal_id: id } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/cannot ask the user/);
    await client.close();

    // el usuario aprueba
    client = await connect(server, "t", (msg) => (/UPDATE/.test(msg) ? { action: "accept", content: { confirm: true } } : { action: "decline" }));
    p = await client.callTool({ name: "propose_change", arguments: { sql: "UPDATE orders SET a=1 WHERE id=1" } });
    id = JSON.parse(p.content[0].text).proposal_id;
    r = await client.callTool({ name: "execute_action", arguments: { proposal_id: id } });
    expect(r.isError).toBeFalsy();
    expect(executed.some((s) => /^UPDATE/.test(s))).toBe(true);
    await client.close();
  });
});

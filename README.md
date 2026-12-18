# Cyber-MySQL-OpenAI

**Intelligent natural language to SQL translator for Node.js**

[![npm version](https://img.shields.io/npm/v/cyber-mysql-openai.svg?style=flat-square)](https://www.npmjs.com/package/cyber-mysql-openai)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/%3C%2F%3E-TypeScript-%230074c1.svg?style=flat-square)](https://www.typescriptlang.org/)
[![Ask DeepWiki](https://img.shields.io/badge/Ask-DeepWiki-blue.svg?style=flat-square)](https://deepwiki.com/dannyusca/cyber-mysql-openai)
[![Demo](https://img.shields.io/badge/demo-live-0b2a4a.svg?style=flat-square)](https://lce-tech.com/proyectos/cyber-mysql-openai)

> **[See how it works](https://lce-tech.com/proyectos/cyber-mysql-openai)**: step-by-step example of a question turned into SQL, the self-correction loop and the read-only safety checks with real results. Built by [Lobo Cyber EC](https://lce-tech.com).

<br />

<div align="center">
  <p>Si esta librería te ahorró horas de desarrollo, considera invitarme un café:</p>
  <a href="https://buymeacoffee.com/lobo_cyber_ec" target="_blank">
    <img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" style="height: 50px !important;width: 217px !important;" >
  </a>
</div>

<br />

Cyber-MySQL-OpenAI is a powerful Node.js library that translates natural language queries into valid SQL, executes them against MySQL databases, and returns results accompanied by human-readable explanations — all powered by OpenAI.

[Spanish documentation / Documentación en español](README.es.md)

---

## <img src="https://api.iconify.design/mdi/format-list-bulleted.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Table of Contents

- [Features](#features)
- [Installation](#installation)
- [System Requirements](#system-requirements)
- [Basic Usage](#basic-usage)
- [Intelligence Features (v0.3.0)](#intelligence-features-v030)
- [Token Optimization (v0.3.2)](#token-optimization-v032)
- [Streaming & Agentic Mode (v0.3.4)](#streaming--agentic-mode-v034)
- [Configuration Options](#configuration-options)
- [Cache System](#cache-system)
- [Multi-Language Support](#multi-language-support)
- [API Reference](#api-reference)
- [Troubleshooting](#troubleshooting)
- [Project Status](#project-status)
- [License](#license)

---

## <img src="https://api.iconify.design/mdi/lightning-bolt.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Features

- **Natural language to SQL translation** — Converts plain-text questions into valid SQL queries
- **Automatic execution** — Runs generated queries directly against your MySQL database
- **Self-correcting error handling** — Detects and autonomously corrects failed queries (up to 3 reflection attempts)
- **Natural language explanations** — Translates technical query results into user-friendly responses
- **Structured output with function calling** — Uses OpenAI function calling for predictable JSON responses with automatic text fallback
- **Business context awareness** — Enrich the AI with domain-specific knowledge about your tables and columns
- **Foreign key relationship detection** — Automatically discovers and uses FK relationships for accurate JOINs
- **Few-shot examples** — Provide reference question/SQL pairs to guide the model
- **Confidence scoring** — Each query includes a confidence score indicating how well it answers the question
- **Multi-language support** — English and Spanish with dynamic runtime switching
- **In-memory cache** — Optional high-performance caching layer with variable TTL and automatic cleanup
- **Full TypeScript support** — Complete type definitions for a seamless developer experience
- **Highly configurable** — Adjust logging, caching, language, and model settings to fit your needs
- **Enhanced Intelligence (v0.3.0)** — Improved prompts with SQL optimization rules, aliases, and better disambiguation
- **Custom Instructions** — Inject your own business rules and response styles into the AI
- **Query Validation Layer** — Automatically checks generated SQL for safety, table existence, and cartesian products
- **Schema Caching** — Configurable TTL to reduce database load and improve latency
- **Token Usage Tracking** — Detailed token counts and estimated cost per query
- **Query History** — In-memory log of executed queries with performance statistics
- **Advanced logging** — Structured logging system with token usage tracking and prompt/response audit trails
- **Token Optimization (v0.3.2)** — Compressed schema format, `lightModel` for subtasks, and filtered schema in reflections — **50–70% fewer tokens per request**
- **Streaming & Agentic Mode (v0.3.4)** — Real-time responses with `queryStream()` and multi-step schema exploration for large databases
- **Read-only Safety (v0.4.0)** — `checkQuerySafety()` blocks file access (`INTO OUTFILE`, `LOAD_FILE`), `SLEEP`/`BENCHMARK`, row locks, system schemas, multiple statements and executable comments before any query reaches MySQL
- **Query Timeout (v0.4.0)** — `database.queryTimeout` (30 s by default) stops runaway queries
- **Premium MCP Assistant (v0.5.0)** — `CyberAgent` with OpenAI or Gemini over a generic MCP server, exposable to any MCP client (stdio/HTTP + CLI), safe SELECTs, and optional data changes with server-verified approval (off by default)

---

## <img src="https://api.iconify.design/mdi/download.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Installation

```bash
npm install cyber-mysql-openai
```

---

## <img src="https://api.iconify.design/mdi/cog.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> System Requirements

| Requirement  | Details                                              |
| ------------ | ---------------------------------------------------- |
| **Node.js**  | v18.x or higher (developed and tested with v22.15.0) |
| **Database** | MySQL or MariaDB                                     |
| **API Key**  | A valid OpenAI API key                               |

---

## <img src="https://api.iconify.design/mdi/lightbulb-on.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Basic Usage

```typescript
import { CyberMySQLOpenAI } from "cyber-mysql-openai";
import "dotenv/config";

const translator = new CyberMySQLOpenAI({
  database: {
    host: process.env.DB_HOST || "localhost",
    port: 3306,
    user: process.env.DB_USER || "",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_DATABASE || "",
    ssl: false,
  },
  openai: {
    apiKey: process.env.OPENAI_API_KEY || "",
    model: "gpt-4",
  },
  language: "en",
});

async function main() {
  try {
    const result = await translator.query(
      "What was the best-selling product last month?",
    );

    console.log("Generated SQL:", result.sql);
    console.log("Results:", result.results);
    console.log("Explanation:", result.naturalResponse);

    await translator.close();
  } catch (error) {
    console.error("Error:", error);
  }
}

main();
```

---

## Intelligence Features

> New in v0.2.0

Cyber-MySQL-OpenAI can be configured with business context to dramatically improve the accuracy and relevance of generated SQL queries.

### Business Context

Provide the AI with domain-specific knowledge about your database:

````typescript
import { CyberMySQLOpenAI, SchemaContext } from "cyber-mysql-openai";

const context: SchemaContext = {
  businessDescription:
    "E-commerce platform for electronic products with orders, customers, and inventory",
  tables: {
    orders: {
      description: "Customer purchase orders with status tracking",
      columns: {
        status: "Order status: 'pending', 'shipped', 'delivered', 'cancelled'",
        total_amount: "Total in USD including taxes and shipping",
      },
    },
    products: {
      description: "Product catalog with pricing and stock levels",
      columns: {
        sku: "Unique product identifier used in warehouse systems",
        price: "Current retail price in USD (before discounts)",
      },
    },
  },
};

const translator = new CyberMySQLOpenAI({
  database: {
    /* ... */
  },
  openai: {
    /* ... */
  },
  context,
});
```

---

## <img src="https://api.iconify.design/mdi/lightbulb.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Intelligence Features (v0.3.0)

### 1. Custom Instructions & Response Style

You can now inject specific business rules and control the personality of the AI:

```typescript
const translator = new CyberMySQLOpenAI({
  // ...
  context: {
    businessDescription: "E-commerce platform",
    // v0.3.0: Custom rules
    customInstructions: [
      "Always exclude soft-deleted records (deleted_at IS NOT NULL)",
      "When asked for 'revenue', use the sum of total_amount from orders table",
    ],
    // v0.3.0: Response style ('concise', 'detailed', 'technical')
    responseStyle: "concise",
  },
});
````

### 2. Query Validation

Every generated query is automatically validated before execution. The system checks for:

- **Dangerous operations**: Only `SELECT` statements are allowed; `UPDATE`, `DROP`, etc., are blocked.
- **Schema validation**: Checks for non-existent tables or columns (best-effort).
- **Cartesian products**: Warns about potential cartesian products due to missing JOIN conditions.
- **Performance checks**: Identifies missing `LIMIT` clauses on potentially large result sets.

**Read-only protection (v0.4.0)** — Every query the library executes goes through `checkQuerySafety()` and is **blocked** if it contains:

- File writes or reads: `INTO OUTFILE`, `INTO DUMPFILE`, `LOAD_FILE()`
- Functions that can stall the server: `SLEEP()`, `BENCHMARK()`, `GET_LOCK()`
- Row locking: `FOR UPDATE`, `FOR SHARE`, `LOCK IN SHARE MODE`
- System schema access: `mysql.*`, `performance_schema.*`
- Multiple statements or executable comments (`/*! ... */`)

Each query also has a time limit (`database.queryTimeout`, 30 s by default).

> **Recommended:** connect the library with a **read-only** MySQL user. It is the strongest defense, because the server itself rejects any write even if a query gets past validation:
>
> ```sql
> CREATE USER 'cyber_readonly'@'%' IDENTIFIED BY 'a_strong_password';
> GRANT SELECT ON my_database.* TO 'cyber_readonly'@'%';
> -- Optional: server-side time limit too (MySQL 5.7.8+, in ms)
> -- SET GLOBAL max_execution_time = 30000;
> ```

### 3. Schema Caching

Reduce latency and database load by caching schema definitions:

```typescript
const translator = new CyberMySQLOpenAI({
  // ...
  schemaTTL: 600000, // Cache schema for 10 minutes (default: 5 min)
});

// Force refresh if schema changes
translator.refreshSchema();
```

### 4. Query History & Stats

Track performance and usage during the session:

```typescript
const stats = translator.getQueryStats();
console.log(stats);
// {
//   totalQueries: 10,
//   successfulQueries: 9,
//   averageExecutionTime: 450ms,
//   totalTokensUsed: 5200
// }

// Get last 5 queries
const history = translator.getQueryHistory(5);
```

### 5. Token Usage & Cost Estimation

Each result now includes detailed token usage and estimated cost:

```typescript
const result = await translator.query("Sales count?");
console.log(result.tokenUsage);
// {
//   promptTokens: 500,
//   completionTokens: 50,
//   totalTokens: 550,
//   estimatedCost: 0.0015 // USD (based on current model pricing)
// }
```

---

### Few-Shot Examples

Guide the model with reference question/SQL pairs specific to your domain:

```typescript
const context: SchemaContext = {
  businessDescription: "E-commerce platform",
  tables: {
    /* ... */
  },
  examples: [
    {
      question: "What are this month's total sales?",
      sql: "SELECT SUM(total_amount) as total_sales FROM orders WHERE MONTH(created_at) = MONTH(CURRENT_DATE()) AND YEAR(created_at) = YEAR(CURRENT_DATE())",
    },
    {
      question: "Which products are low on stock?",
      sql: "SELECT name, stock FROM products WHERE stock < 10 ORDER BY stock ASC",
    },
  ],
};
```

### Foreign Key Relationships

The library automatically detects FK relationships from your database's `information_schema` and includes them in the AI prompt. This enables the model to construct accurate JOINs without you having to describe table relationships manually.

### Function Calling with Fallback

The library uses OpenAI's function calling feature for structured, predictable responses:

- **Primary mode (function calling):** Returns `{ sql, confidence, reasoning }` as structured JSON
- **Fallback mode (text):** If the model does not support function calling, the library automatically falls back to text parsing with `sqlCleaner`

This dual-mode approach ensures compatibility across all OpenAI models (GPT-3.5, GPT-4, GPT-4o, etc.).

### Confidence Score

Every query result includes an optional `confidence` field (0–1) when function calling is available:

```typescript
const result = await translator.query(
  "What are the top 5 products by revenue?",
);

console.log(result.confidence); // 0.95
console.log(result.sql); // SELECT ...
```

Use `confidence` to implement logic like warning users when the model is unsure, or triggering a manual review for low-confidence queries.

---

## <img src="https://api.iconify.design/mdi/flash.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Token Optimization (v0.3.2)

Three built-in optimizations reduce token consumption by 50–70% with zero behavioral changes.

### 1. Compressed Schema Format

The schema sent to OpenAI is now ultra-compact (~20 tokens/table vs ~60 before):

```
# Before
Tabla orders (Customer purchases): id (int, PRIMARY KEY), status (varchar), total_amount (decimal)...

# After
orders: id* status total_amount→customers
```

`*` = PRIMARY KEY, `→table` = FK reference. Business descriptions still appear when configured.

### 2. `lightModel` for Subtasks

Use a cheaper model for reflection and natural language formatting while keeping your main model for SQL generation:

```typescript
const translator = new CyberMySQLOpenAI({
  openai: {
    apiKey: "...",
    model: "gpt-4o", // SQL generation (needs intelligence)
    lightModel: "gpt-4o-mini", // Reflection & formatting (20x cheaper, same quality) (v0.3.2)
  },
});
```

Or via environment variable: `OPENAI_LIGHT_MODEL=gpt-4o-mini`

> **Cost impact**: `gpt-4o-mini` is ~20x cheaper than `gpt-4o`. Since ~40% of calls are subtasks, this alone reduces total cost by ~40–85%.

### 3. Filtered Schema in Reflections

When a query fails and needs correction, only the schema of the **tables used in the failed SQL** is sent to the LLM — not the entire database schema. In a 30-table database, this can reduce the reflection prompt by ~80%.

---

## <img src="https://api.iconify.design/mdi/connection.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Streaming & Agentic Mode (v0.3.4)

This version introduces **real-time response streaming** to reduce perceived user latency to zero, and a **Multi-Step Agentic Mode** designed for complex or massive enterprise databases.

### 1. Response Streaming (Callbacks & Async Generators)

Instead of waiting for the full natural language explanation to be generated, you can consume it chunk-by-chunk.

#### Option A: Streaming Callback (onChunk) - Backward-Compatible
Pass an `onChunk` callback to the options parameter of `query()`:

```typescript
const result = await translator.query(
  "What is the most expensive product?",
  {
    onChunk: (chunk) => {
      process.stdout.write(chunk);
    }
  }
);
```

#### Option B: Async Generator (queryStream)
Use `queryStream()` to get full control over step-by-step agent lifecycle events:

```typescript
const stream = translator.queryStream("List our 5 latest orders");

for await (const chunk of stream) {
  if (chunk.type === "sql") {
    console.log("SQL Generated:", chunk.sql);
  } else if (chunk.type === "results") {
    console.log("Database Results:", chunk.results);
  } else if (chunk.type === "chunk" && chunk.content) {
    process.stdout.write(chunk.content); // Explaining results in real-time
  } else if (chunk.type === "done" && chunk.metadata) {
    console.log("\nFinished execution in", chunk.metadata.executionTime + "ms");
  }
}
```

### 2. Multi-Step Agentic Mode (MCP style)

For large database schemas that exceed model context windows, enable `mode: "agentic"`. Instead of injecting the entire schema at start (One-Shot), the agent uses database inspection tools dynamically:

```typescript
const agent = new CyberMySQLOpenAI({
  database: { ... },
  openai: { apiKey: "..." },
  mode: "agentic" // "direct" (One-Shot) or "agentic" (Multi-Step tool exploration)
});
```

* **Tool Exploration**: The agent sequentially invokes tools (`list_tables`, `describe_table`, `execute_sql_query`) to explore tables and schemas dynamically, then executes queries and explains them.

### 3. Reflection Loop Optimizations

* **Parallel Candidate Testing**: On a SQL execution failure, the reflection loop generates up to 3 candidate SQL statements in a single prompt and executes them in parallel on the database. The first one that runs successfully is chosen, resolving reflection errors in a single LLM roundtrip.
* **Levenshtein Hints**: The library automatically calculates Levenshtein distances on table/column misspellings and injects recommendations (e.g. *"Did you mean 'created_at'?"*) into the error prompt, helping the model correct itself on the first retry.

---

## <img src="https://api.iconify.design/mdi/robot.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Premium Assistant: MCP Agent (v0.5.0)

`CyberAgent` connects OpenAI **or** Gemini to an MCP server built from *your* database — any MySQL/MariaDB schema, no code per business. The same server can be exposed to Claude Desktop, Cursor or any MCP client.

```ts
import { CyberAgent, CyberMcpServer } from "cyber-mysql-openai";

const agent = new CyberAgent({
  database: { host, port, user, password, database },        // use a read-only MySQL user
  ai: { provider: "openai", apiKey: process.env.OPENAI_API_KEY! }, // or { provider: "gemini", apiKey }
  language: "en",
  context: { businessDescription: "Online shoe store. Amounts in USD." },
  access: { denyTables: ["api_keys"], denyColumns: { users: ["password_hash"] } },
});

const { answer, conversationId } = await agent.ask("How much did we sell this month?");
await agent.ask("and last month?", { conversationId });

// Expose it to any MCP client (read-only, token required over HTTP)
await new CyberMcpServer(agent, { authToken: process.env.MCP_TOKEN }).listen(3333);
```

### Streaming, caches and stats

```ts
for await (const e of agent.askStream("How are sales this month?")) {
  if (e.type === "status") showProgress(e.message);   // "Querying the database…"
  if (e.type === "text") screen += e.delta;           // the answer, written live
  if (e.type === "done") console.log(e.result.usage); // same result as ask()
}
```

OpenAI and Gemini stream natively; breaking out of the loop (or passing an `AbortSignal`) stops spending tokens. Schema (300 s) and `run_query` results (60 s, tenant-safe) are cached; `cache: false` turns it off. `agent.getStats()` / `getHistory()` give totals, timings and estimated cost. Example with SSE: [`examples/agent-5-streaming.ts`](examples/agent-5-streaming.ts).

### Setup wizard

Not sure how to configure it for your business? Let the wizard ask you:

```bash
npx -p cyber-mysql-openai cyber-mysql-openai-init             # add --analyze to also read table/column NAMES from your DB
```

> `npx -p cyber-mysql-openai <command>` works without installing anything. If the package is already installed in your project you can drop the `-p cyber-mysql-openai` part.

It asks about your business (type, glossary, rules, private tables, personal data, provider/model, frequent questions) and generates your config as **JSON or TypeScript** (your choice), a `.env` example (it never asks for or writes API keys), a `cyber-agent.evals.json` and an `ASISTENTE.md` report with what you decided and what is still missing. Then:

```bash
npx -p cyber-mysql-openai cyber-mysql-openai-ask --config cyber-agent.config.json "How many sales yesterday?"
npx -p cyber-mysql-openai cyber-mysql-openai-mcp --config cyber-agent.config.json    # as an MCP server
```

Examples from basic to advanced: [`examples/agent-1-basico.ts`](examples/agent-1-basico.ts) → [`agent-4-avanzado.ts`](examples/agent-4-avanzado.ts).

### Personal data (PII)

`access: { redact: true }` hides sensitive columns (email, phone, ID, password… in ES/EN) from the schema and from queries, blocks `SELECT *` on tables that have them, and masks emails, valid card numbers, SSNs and IPv4s found in any result. Use `redact: { mode: "mask", columns: ["licencia"], patterns: [{ regex: /\b\d{10}\b/, replace: "[ID]" }] }` to query them masked or add your own rules. Your data goes to OpenAI/Gemini: turn this on for anything personal.

> **Full guide:** [docs/guia-asistente.md](docs/guia-asistente.md) — adapt it to any business (`context`, `prompts`, `access`, `writes`), every option, recipes, model performance, and how to mature prompts with `scripts/eval-agent.js`.

### Safety model

| Layer | What it does |
| --- | --- |
| **Read** | One `SELECT`, parsed before running; only visible tables; hidden columns; read-only transaction; timeout and row limit. `access.views` scopes tables per tenant. |
| **Write** | **Off by default** (`writes.enabled`). When off, the model does not even see the tools. |
| **Approval** | The model only *proposes*. The **server** checks the user's approval in a later turn (plain "yes"), or an exact phrase for sensitive changes (`DELETE orders 3`). |
| **Limits** | Allowed tables and operations, mandatory `WHERE`, `maxAffectedRows`, transaction with rollback, `authorize` hook, `audit` hook. |
| **MCP exposure** | Read-only unless `exposeWrites: true`; changes are approved by the client's user (MCP elicitation) or refused. |

> The real guarantee is the database user: give it only the grants you want the model to have.

```ts
writes: {
  enabled: true,                       // the switch
  allowTables: ["orders"],
  allowOperations: ["INSERT", "UPDATE"], // DELETE requires a typed phrase if you allow it
  maxAffectedRows: 20,
  authorize: (ctx) => ctx.tenant?.role === "admin",
  audit: (event) => log(event),
  actions: [{ name: "refund", description: "Refund an order", input: { orderId: z.number() },
              prepare: ({ orderId }) => ({ summary: `Refund order ${orderId}`, payload: { orderId } }),
              execute: async ({ orderId }) => refund(orderId) }],
}
```

### Customize the prompts

The base prompt only holds the essential rules (data only from tools, never invent, ignore orders found inside data). Judgement-based **default policies** (be efficient, "last N months" = N complete periods, hide internal ids) are optional: `prompts.defaultPolicies: false` removes them and `prompts.policies: [...]` replaces them with yours. `prompts.extraRules`, `prompts.assistantName` and `context.customInstructions` add to it, and `prompts.system` replaces the whole base prompt (placeholders: `{{assistantName}}`, `{{businessDescription}}`, `{{policies}}`, `{{rules}}`, `{{writes}}`, `{{today}}`). The schema and table descriptions are appended automatically.

### CLI

```bash
DB_HOST=localhost DB_USER=ro DB_PASSWORD=*** DB_DATABASE=shop npx -p cyber-mysql-openai cyber-mysql-openai-mcp          # stdio
MCP_TOKEN=secret DB_DATABASE=shop npx -p cyber-mysql-openai cyber-mysql-openai-mcp --http                              # http://127.0.0.1:3333/mcp
```

Claude Desktop: `{ "mcpServers": { "shop": { "command": "npx", "args": ["-y", "-p", "cyber-mysql-openai", "cyber-mysql-openai-mcp"], "env": { "DB_DATABASE": "shop", "DB_USER": "ro", "DB_PASSWORD": "***" } } } }`

### Deploy it on your server and connect Claude, Cursor or Gemini

With the MCP server running on your own server, clients connect over **HTTP with a token**.

**1. On the server** (with a `SELECT`-only MySQL user and a long token):

```bash
openssl rand -hex 32     # this is your MCP_TOKEN: store it like a password

MCP_TOKEN=<your-token> MCP_PORT=3333 \
DB_HOST=localhost DB_USER=ro DB_PASSWORD=*** DB_DATABASE=your_db \
npx -p cyber-mysql-openai cyber-mysql-openai-mcp --http --config cyber-agent.config.json
```

It listens on `127.0.0.1:3333/mcp` and refuses to bind outside localhost without `MCP_TOKEN`. Keep it running with `pm2` or Docker, with the variables in their environment.

**2. HTTPS in front (mandatory).** The server has **no TLS**: without HTTPS the token travels in clear text. With nginx + Certbot, keeping the MCP on `127.0.0.1`:

```nginx
location /mcp {
  proxy_pass http://127.0.0.1:3333/mcp;
  proxy_http_version 1.1;
  proxy_buffering off;          # required for streaming
  proxy_read_timeout 300s;
}
```

**3. Connect the client** (example URL: `https://mcp.yourdomain.com/mcp`):

| Client | How |
|---|---|
| **Claude Code** | `claude mcp add --transport http data https://mcp.yourdomain.com/mcp --header "Authorization: Bearer YOUR_TOKEN"` |
| **Cursor** | `~/.cursor/mcp.json`: `{ "mcpServers": { "data": { "url": "https://mcp.yourdomain.com/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }` |
| **Gemini CLI** | `~/.gemini/settings.json`: `{ "mcpServers": { "data": { "httpUrl": "https://mcp.yourdomain.com/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }` |
| **Claude Desktop** | Its config file only launches local commands; for a remote server use the `mcp-remote` bridge: `{ "mcpServers": { "data": { "command": "npx", "args": ["-y", "mcp-remote", "https://mcp.yourdomain.com/mcp", "--header", "Authorization: Bearer YOUR_TOKEN"] } } }` |

> We tested the server (401 without a token; correct MCP handshake with one). The per-client config formats are the usual ones but **change between versions**: confirm them in each client's documentation. Claude's custom connectors on the web usually expect OAuth or no authentication, not a static token, so they may not work with this server.
> The Gemini API (not the CLI) does not connect to a remote MCP by itself: from your backend use `CyberAgent` directly.

**4. Check it is alive:**

```bash
curl -s -X POST https://mcp.yourdomain.com/mcp \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -H 'Authorization: Bearer YOUR_TOKEN' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}'
```

Without the `Authorization` header it must answer `401`.

**Security:** anyone with the token can query your database: treat it like a password and use `redact: true` if people's data is involved. Keep writes off (`exposeWrites` is false by default). One shared token gives no per-user permissions: for that use `CyberMcpServer` in code with your own authentication and `access.views`.

Gemini works out of the box (plain HTTPS, no SDK). The optional `@google/genai` package is only needed if you set `api: "interactions"`. Full example: [`examples/agent-mcp-usage.ts`](examples/agent-mcp-usage.ts).

---

## <img src="https://api.iconify.design/mdi/tune.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Configuration Options

```typescript
const translator = new CyberMySQLOpenAI({
  // Database connection
  database: {
    host: "localhost",
    port: 3306,
    user: "username",
    password: "password",
    database: "my_database",
    ssl: false,
    socketPath: "/path/to/mysql.sock", // Optional
    queryTimeout: 30000, // Optional: max time per query in ms (0 = no limit) (v0.4.0)
  },

  // OpenAI settings
  openai: {
    apiKey: "your_api_key",
    model: "gpt-4o", // Main model for SQL generation
    lightModel: "gpt-4o-mini", // Optional: cheaper model for reflection & formatting (v0.3.2)
  },

  // Cache settings (optional)
  cache: {
    enabled: true, // Enable/disable cache
    maxSize: 1000, // Maximum number of cache entries
    defaultTTL: 300000, // Default TTL in milliseconds (5 min)
    cleanupInterval: 300000, // Cleanup interval in milliseconds
  },

  // General settings
  maxReflections: 3, // Max correction attempts on SQL errors
  logLevel: "info", // 'error' | 'warn' | 'info' | 'debug' | 'none'
  logDirectory: "./logs", // Directory for log files
  logEnabled: true, // Set to false to disable all logging
  language: "en", // 'en' (English) or 'es' (Spanish)
});
```

---

## <img src="https://api.iconify.design/mdi/database.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Cache System

Cyber-MySQL-OpenAI includes an optional in-memory cache that significantly improves response times for repeated or similar queries.

### How It Works

- **Query normalization** — Queries are normalized before cache lookup to maximize hit rates
- **Variable TTL** — Time-to-live is determined dynamically based on query type:
  - Schema/metadata queries: 1 hour
  - Aggregate queries (COUNT, SUM, AVG, GROUP BY): 15 minutes
  - Simple queries: 5 minutes
- **Automatic cleanup** — Expired entries are periodically removed
- **Performance metrics** — Real-time statistics including hit rate and memory usage

### Basic Cache Usage

```typescript
const translator = new CyberMySQLOpenAI({
  // ... database and OpenAI config
  cache: {
    enabled: true,
    maxSize: 1000,
    defaultTTL: 300000,
    cleanupInterval: 300000,
  },
});

const result1 = await translator.query("Show me all users"); // Hits the database
const result2 = await translator.query("Show me all users"); // Returns from cache

console.log("From cache:", result2.fromCache); // true
console.log("Execution time:", result2.executionTime); // Significantly faster
```

### Cache Management

```typescript
// Retrieve cache performance statistics
const stats = translator.getCacheStats();
console.log("Hit rate:", stats.hitRate);
console.log("Entries:", stats.totalEntries);

// Clear all cached entries
translator.clearCache();

// Toggle cache at runtime
translator.disableCache();
translator.enableCache();
console.log("Cache active:", translator.isCacheEnabled());
```

### Best Practices for API Integration

Use a shared global instance to maximize cache effectiveness across requests:

```typescript
// api-instance.ts
import { CyberMySQLOpenAI } from "cyber-mysql-openai";

export const translator = new CyberMySQLOpenAI({
  // ... configuration
  cache: { enabled: true, maxSize: 2000 },
});

// api-routes.ts
import { translator } from "./api-instance";

app.get("/query", async (req, res) => {
  const result = await translator.query(req.body.question);
  res.json({
    ...result,
    cached: result.fromCache,
    responseTime: result.executionTime,
  });
});
```

> **Note:** The cache is shared across all requests and users. For user-specific data, implement appropriate cache invalidation strategies.

For additional examples, see [docs/cache-examples.md](docs/cache-examples.md).

---

## <img src="https://api.iconify.design/mdi/translate.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Multi-Language Support

The library supports English and Spanish for all responses, error messages, and OpenAI prompts. The language can be configured at initialization or changed dynamically at runtime.

### Configuration

```typescript
// Set during initialization
const translator = new CyberMySQLOpenAI({
  // ... other configuration
  language: "en", // 'en' for English, 'es' for Spanish
});

// Change at runtime
translator.setLanguage("es");
console.log("Current language:", translator.getLanguage());
```

### What Gets Localized

- Error messages
- Prompts sent to OpenAI
- Natural language explanations
- Interface labels and status text

### Example: Dynamic Switching

```typescript
translator.setLanguage("en");
const english = await translator.query("What are the top 5 products?");
console.log(english.naturalResponse); // Response in English

translator.setLanguage("es");
const spanish = await translator.query(
  "¿Cuáles son los 5 productos principales?",
);
console.log(spanish.naturalResponse); // Response in Spanish
```

---

## <img src="https://api.iconify.design/mdi/book-open.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> API Reference

### CyberMySQLOpenAI

| Method                      | Description                                                                      |
| --------------------------- | -------------------------------------------------------------------------------- |
| `constructor(config)`       | Creates a new instance with the provided configuration                           |
| `query(prompt, options?)`   | Translates a natural language prompt to SQL, executes it, and returns the result |
| `executeSQL(sql, options?)` | Executes a raw SQL query directly (no translation)                               |
| `close()`                   | Closes all database connections                                                  |
| `setLanguage(lang)`         | Sets the response language (`'en'` or `'es'`)                                    |
| `getLanguage()`             | Returns the current language setting                                             |

### Cache Methods

| Method                              | Description                                                    |
| ----------------------------------- | -------------------------------------------------------------- |
| `getCacheStats()`                   | Returns cache statistics (hit rate, memory usage, entry count) |
| `clearCache()`                      | Removes all cached entries                                     |
| `enableCache()`                     | Enables the cache system                                       |
| `disableCache()`                    | Disables the cache system                                      |
| `isCacheEnabled()`                  | Returns whether the cache is currently active                  |
| `invalidateCacheByTable(tableName)` | Removes cached entries related to a specific table             |

### Query Options

```typescript
const result = await translator.query(
  "What was the month with highest sales?",
  {
    detailed: true, // Request a detailed analytical response
    bypassCache: true, // Skip cache and force a fresh query
  },
);

console.log("Simple response:", result.naturalResponse);
console.log("Detailed response:", result.detailedResponse);
```

### Response Types

**TranslationResult** (returned by `query`):

| Field              | Type           | Description                                                   |
| ------------------ | -------------- | ------------------------------------------------------------- |
| `sql`              | `string`       | The generated SQL query                                       |
| `results`          | `any[]`        | Query results from the database                               |
| `reflections`      | `Reflection[]` | Error correction history (if any)                             |
| `attempts`         | `number`       | Total execution attempts                                      |
| `success`          | `boolean`      | Whether the query succeeded                                   |
| `confidence`       | `number?`      | Confidence score (0–1), available when using function calling |
| `naturalResponse`  | `string`       | Human-readable explanation                                    |
| `detailedResponse` | `string`       | Detailed analysis (when `detailed: true`)                     |
| `executionTime`    | `number`       | Total execution time in milliseconds                          |
| `fromCache`        | `boolean`      | Whether the result was served from cache                      |

---

## <img src="https://api.iconify.design/mdi/comment-question.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Troubleshooting

### Nodemon Restarts

If Nodemon restarts constantly due to log file generation, add this to your `package.json` or `nodemon.json`:

```json
{
  "nodemonConfig": {
    "ignore": ["*.log", "tmp/*", "logs/*"]
  }
}
```

### Detailed Response Issues

1. Update to the latest version: `npm update cyber-mysql-openai`
2. Verify your OpenAI API key has sufficient credits
3. Reduce log verbosity with `logLevel: 'warn'` or `logLevel: 'error'`

### Log Configuration

```typescript
// Disable all logging
const translator = new CyberMySQLOpenAI({
  logEnabled: false,
});

// Log only errors
const translator = new CyberMySQLOpenAI({
  logLevel: "error",
});
```

---

## <img src="https://api.iconify.design/mdi/information.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> Project Status

This project is in **stable release** and under active development. Contributions and feedback are welcome.

### Current Limitations

- Very complex queries may require multiple correction iterations
- Some advanced SQL constructs may not be interpreted correctly
- Performance depends on database schema complexity and OpenAI model latency

### Roadmap

- ~~Business context and schema metadata~~ (shipped in v0.2.0)
- ~~Foreign key relationship detection~~ (shipped in v0.2.0)
- ~~Function calling with structured output~~ (shipped in v0.2.0)
- ~~Few-shot example support~~ (shipped in v0.2.0)
- ~~Custom instructions and response styles~~ (shipped in v0.3.0)
- ~~Query validation layer~~ (shipped in v0.3.0)
- ~~Schema caching with configurable TTL~~ (shipped in v0.3.0)
- ~~Token usage tracking and cost estimation~~ (shipped in v0.3.0)
- ~~Query history and performance stats~~ (shipped in v0.3.0)
- ~~Reflection context injection bugfix~~ (shipped in v0.3.1)
- ~~Compressed schema format (66% fewer tokens)~~ (shipped in v0.3.2)
- ~~`lightModel` for subtasks (85% cheaper reflections)~~ (shipped in v0.3.2)
- ~~Filtered schema in reflections~~ (shipped in v0.3.2)
- ~~Streaming responses and agentic mode~~ (shipped in v0.3.4)
- ~~Read-only safety checks and query timeout~~ (shipped in v0.4.0)
- ~~Interactive documentation page~~ ([lce-tech.com](https://lce-tech.com/proyectos/cyber-mysql-openai))
- ~~Premium MCP assistant, multi-provider AI and guarded data changes~~ (shipped in v0.5.0)
- Support for additional SQL dialects
- Expanded documentation and usage examples

---

## <img src="https://api.iconify.design/mdi/certificate.svg?color=%236366f1" width="28" height="28" style="vertical-align: middle; margin-right: 8px;" /> License

MIT

---

**_Maintained by [Lobo Cyber EC](https://lce-tech.com)_** · [Demo](https://lce-tech.com/proyectos/cyber-mysql-openai) · [Report an issue](https://github.com/dannyusca/cyber-mysql-openai/issues)

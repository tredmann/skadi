# Console MCP Chat Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a Node.js + TypeScript REPL that lets the user chat with a local Ollama model that can call tools provided by one or more HTTP-based MCP servers configured via YAML.

**Architecture:** Five focused modules under `src/`. `config.ts` loads + zod-validates YAML. `mcp-pool.ts` connects to all configured MCP servers in parallel, namespaces tools as `<server>__<tool>`, and exposes a single `dispatch()`. `chat.ts` runs the Ollama tool-call loop and streams the final answer. `ui.ts` is pure terminal formatting helpers. `index.ts` parses args, builds the pool + chat context, and runs the readline REPL with slash commands. Test helpers spin up a real in-process MCP server and a stub Ollama client so behaviour is exercised end-to-end without external services.

**Tech Stack:** TypeScript (ESM, `"type": "module"`), `tsx` for run, `vitest` for tests, `ollama` JS client, `@modelcontextprotocol/sdk`, `yaml`, `zod`, `chalk`, `node:readline/promises`.

**Spec:** `docs/superpowers/specs/2026-04-26-console-mcp-chat-client-design.md`

---

## File Structure

```
skadi/
├── src/
│   ├── index.ts          # CLI entry, arg parsing, REPL loop, signal handling
│   ├── config.ts         # YAML load + zod schema
│   ├── mcp-pool.ts       # Multi-server connection, namespacing, dispatch
│   ├── chat.ts           # Ollama call + tool-call resolution loop
│   └── ui.ts             # Colors, banners, formatting helpers
├── test/
│   ├── config.test.ts
│   ├── mcp-pool.test.ts
│   ├── chat.test.ts
│   └── helpers/
│       ├── fake-mcp-server.ts
│       └── fake-ollama.ts
├── config.example.yaml
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── .gitignore
└── README.md
```

Module responsibilities (one each):

- `config.ts` — file path → typed config or readable error + exit.
- `mcp-pool.ts` — server configs in, namespaced tool list + dispatcher out. Owns all `Client` instances.
- `chat.ts` — given history + pool + ollama client, run one user turn (tool-call loop, streaming final answer, rollback on failure).
- `ui.ts` — pure formatting/coloring; only writes to stdout/stderr.
- `index.ts` — CLI glue, REPL, slash commands, signal handling.

---

## Task 0: Scaffold the project

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`

- [ ] **Step 1: Create `.gitignore`**

```
node_modules/
dist/
*.log
.env
.DS_Store
config.yaml
```

(`config.yaml` is gitignored because it can hold real auth tokens. Only `config.example.yaml` is committed.)

- [ ] **Step 2: Create `package.json`**

```json
{
  "name": "skadi",
  "version": "0.1.0",
  "type": "module",
  "private": true,
  "scripts": {
    "start": "tsx src/index.ts",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "chalk": "^5.3.0",
    "ollama": "^0.5.0",
    "yaml": "^2.5.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "tsx": "^4.16.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

- [ ] **Step 3: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "noEmit": true,
    "isolatedModules": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src/**/*", "test/**/*"]
}
```

- [ ] **Step 4: Create `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 10_000,
  },
});
```

- [ ] **Step 5: Install dependencies**

Run: `npm install`
Expected: dependencies install, no errors. `package-lock.json` is created.

- [ ] **Step 6: Verify scaffolding**

Run: `npm run typecheck`
Expected: passes (no source files yet).

Run: `npm test`
Expected: vitest reports `No test files found` and exits 0 (or non-zero — both acceptable; we just want vitest to start without crashing).

- [ ] **Step 7: Commit**

```bash
git add .gitignore package.json package-lock.json tsconfig.json vitest.config.ts
git commit -m "chore: scaffold TypeScript ESM project with vitest"
```

---

## Task 1: UI helpers (`src/ui.ts`)

**Files:**
- Create: `src/ui.ts`
- Create: `test/ui.test.ts`

`truncate` is the only pure helper that benefits from unit tests. The rest are thin chalk wrappers that print to stdout/stderr — covered indirectly by manual acceptance and by chat-loop tests. Keep them small and obvious.

- [ ] **Step 1: Write the failing test for `truncate`**

`test/ui.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { truncate } from "../src/ui.js";

describe("truncate", () => {
  it("returns the string unchanged when shorter than max", () => {
    expect(truncate("hello", 10)).toBe("hello");
  });

  it("returns the string unchanged when equal to max", () => {
    expect(truncate("hello", 5)).toBe("hello");
  });

  it("cuts and appends an ellipsis when longer than max", () => {
    expect(truncate("hello world", 5)).toBe("hello…");
  });

  it("treats max <= 0 as disabled and returns input unchanged", () => {
    expect(truncate("hello world", 0)).toBe("hello world");
    expect(truncate("hello world", -1)).toBe("hello world");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- ui`
Expected: FAIL — `Cannot find module '../src/ui.js'`.

- [ ] **Step 3: Implement `src/ui.ts`**

```ts
import chalk from "chalk";

export type ServerSummary = {
  name: string;
  status: "ok" | "failed";
  toolCount: number;
  failure?: string;
};

export function truncate(s: string, max: number): string {
  if (max <= 0) return s;
  if (s.length <= max) return s;
  return s.slice(0, max) + "…";
}

export function printBanner(opts: { model: string; host: string; servers: ServerSummary[] }): void {
  process.stdout.write(chalk.bold(`model: ${opts.model}\n`));
  process.stdout.write(`host:  ${opts.host}\n`);
  for (const s of opts.servers) {
    if (s.status === "ok") {
      process.stdout.write(chalk.green(`✓ ${s.name} (${s.toolCount} tools)\n`));
    } else {
      process.stdout.write(chalk.yellow(`✗ ${s.name} — failed: ${s.failure ?? "unknown"}\n`));
    }
  }
  process.stdout.write("\n");
}

export function renderToolCall(name: string, args: unknown, maxChars: number): void {
  const argsText = truncate(safeStringify(args), maxChars);
  process.stdout.write(chalk.dim(`→ ${name}(${argsText})\n`));
}

export function renderToolResult(text: string, maxChars: number): void {
  const out = truncate(text, maxChars);
  process.stdout.write(chalk.dim(`  ${out}\n`));
}

export function printAssistantPrefix(): void {
  process.stdout.write(chalk.green("assistant> "));
}

export function printAssistantChunk(text: string): void {
  process.stdout.write(text);
}

export function printAssistantEnd(): void {
  process.stdout.write("\n");
}

export function printWarning(msg: string): void {
  process.stderr.write(chalk.yellow(`warning: ${msg}\n`));
}

export function printError(msg: string): void {
  process.stderr.write(chalk.red(`error: ${msg}\n`));
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- ui`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/ui.ts test/ui.test.ts
git commit -m "feat(ui): truncate helper and chalk-based terminal output"
```

---

## Task 2: Config loader (`src/config.ts`)

**Files:**
- Create: `src/config.ts`
- Create: `test/config.test.ts`
- Create: `test/helpers/tmp.ts`

- [ ] **Step 1: Write the temp-file helper**

`test/helpers/tmp.ts`:

```ts
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function withTempConfig(contents: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "skadi-cfg-"));
  const path = join(dir, "config.yaml");
  writeFileSync(path, contents, "utf8");
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
```

- [ ] **Step 2: Write the failing test suite**

`test/config.test.ts`:

```ts
import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig, ConfigError } from "../src/config.js";
import { withTempConfig } from "./helpers/tmp.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function load(yaml: string) {
  const t = withTempConfig(yaml);
  cleanups.push(t.cleanup);
  return loadConfig(t.path);
}

describe("loadConfig", () => {
  it("parses a full config and applies defaults", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
`);
    expect(cfg.ollama.model).toBe("llama3.1");
    expect(cfg.ollama.max_tool_iterations).toBe(25);
    expect(cfg.ui.tool_result_max_chars).toBe(200);
    expect(cfg.mcp_servers).toHaveLength(1);
  });

  it("preserves user-provided overrides for max_tool_iterations and ui.tool_result_max_chars", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
  max_tool_iterations: 5
ui:
  tool_result_max_chars: 50
mcp_servers:
  - name: a
    url: https://example.com/a
`);
    expect(cfg.ollama.max_tool_iterations).toBe(5);
    expect(cfg.ui.tool_result_max_chars).toBe(50);
  });

  it("passes through ollama options and headers", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
  options:
    temperature: 0.7
    num_ctx: 8192
mcp_servers:
  - name: a
    url: https://example.com/a
    headers:
      Authorization: Bearer xyz
`);
    expect(cfg.ollama.options).toEqual({ temperature: 0.7, num_ctx: 8192 });
    expect(cfg.mcp_servers[0]!.headers).toEqual({ Authorization: "Bearer xyz" });
  });

  it("accepts ui.tool_result_max_chars: 0 (truncation disabled)", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
ui:
  tool_result_max_chars: 0
mcp_servers:
  - name: a
    url: https://example.com/a
`);
    expect(cfg.ui.tool_result_max_chars).toBe(0);
  });

  it("throws ConfigError when the file does not exist", () => {
    const missing = join(tmpdir(), "skadi-does-not-exist-" + Date.now() + ".yaml");
    expect(() => loadConfig(missing)).toThrow(ConfigError);
    expect(() => loadConfig(missing)).toThrow(/not found|ENOENT/i);
  });

  it("throws ConfigError on malformed YAML", () => {
    expect(() => load("ollama: [unclosed")).toThrow(ConfigError);
  });

  it("throws ConfigError when ollama.model is missing", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
mcp_servers:
  - name: a
    url: https://example.com/a
`),
    ).toThrow(/ollama\.model/);
  });

  it("throws ConfigError when mcp_servers is empty", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers: []
`),
    ).toThrow(/mcp_servers/);
  });

  it("throws ConfigError when a server name is invalid", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: weather__bad
    url: https://example.com/x
`),
    ).toThrow(/name/);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- config`
Expected: FAIL — `Cannot find module '../src/config.js'`.

- [ ] **Step 4: Implement `src/config.ts`**

```ts
import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const ServerConfigSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/, "must match /^[a-zA-Z0-9_-]+$/ and not contain '__'")
    .refine((s) => !s.includes("__"), "must not contain '__' (used as namespace separator)"),
  url: z.string().url(),
  headers: z.record(z.string()).optional(),
});

const ConfigSchema = z.object({
  ollama: z.object({
    host: z.string().url(),
    model: z.string().min(1),
    system: z.string().optional(),
    options: z.record(z.unknown()).optional(),
    max_tool_iterations: z.number().int().positive().default(25),
  }),
  ui: z
    .object({
      tool_result_max_chars: z.number().int().nonnegative().default(200),
    })
    .default({ tool_result_max_chars: 200 }),
  mcp_servers: z.array(ServerConfigSchema).min(1, "mcp_servers must have at least one entry"),
});

export type Config = z.infer<typeof ConfigSchema>;
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

export function loadConfig(path: string): Config {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    const msg = (err as NodeJS.ErrnoException).code === "ENOENT"
      ? `config file not found: ${path}`
      : `failed to read ${path}: ${(err as Error).message}`;
    throw new ConfigError(msg);
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    throw new ConfigError(`invalid YAML in ${path}: ${(err as Error).message}`);
  }

  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("\n");
    throw new ConfigError(`invalid config in ${path}:\n${issues}`);
  }
  return result.data;
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- config`
Expected: PASS, 9 tests.

- [ ] **Step 6: Commit**

```bash
git add src/config.ts test/config.test.ts test/helpers/tmp.ts
git commit -m "feat(config): YAML + zod loader with readable error reporting"
```

---

## Task 3: stringifyToolResult helper (`src/chat.ts`)

We carve `chat.ts` in two passes: first the pure result-stringifier (testable in isolation), then the loop. This lets the loop tests reuse `stringifyToolResult` without re-deriving it.

**Files:**
- Create: `src/chat.ts`
- Create: `test/chat-stringify.test.ts`

- [ ] **Step 1: Write the failing test**

`test/chat-stringify.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { stringifyToolResult } from "../src/chat.js";

describe("stringifyToolResult", () => {
  it("joins text parts with newlines", () => {
    expect(
      stringifyToolResult({
        content: [
          { type: "text", text: "line one" },
          { type: "text", text: "line two" },
        ],
      }),
    ).toBe("line one\nline two");
  });

  it("JSON-stringifies non-text parts", () => {
    expect(
      stringifyToolResult({
        content: [{ type: "image", data: "abc", mimeType: "image/png" }],
      }),
    ).toBe('{"type":"image","data":"abc","mimeType":"image/png"}');
  });

  it("prefixes errors with 'Error: '", () => {
    expect(
      stringifyToolResult({
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
    ).toBe("Error: boom");
  });

  it("handles empty content", () => {
    expect(stringifyToolResult({ content: [] })).toBe("");
    expect(stringifyToolResult({ isError: true, content: [] })).toBe("Error: ");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- chat-stringify`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the stringifier in `src/chat.ts`**

Create `src/chat.ts` with the type definitions and the helper. (The full chat loop arrives in later tasks.)

```ts
export type ToolContentPart =
  | { type: "text"; text: string }
  | { type: string; [key: string]: unknown };

export type ToolResult = {
  isError?: boolean;
  content: ToolContentPart[];
};

export function stringifyToolResult(result: ToolResult): string {
  const text = result.content
    .map((part) =>
      part.type === "text" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : JSON.stringify(part),
    )
    .join("\n");
  return result.isError ? `Error: ${text}` : text;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- chat-stringify`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/chat.ts test/chat-stringify.test.ts
git commit -m "feat(chat): stringify MCP tool results for assistant turn messages"
```

---

## Task 4: Fake MCP server helper (`test/helpers/fake-mcp-server.ts`)

We want real MCP roundtrips in `mcp-pool` and `chat` tests, so this helper spins up an in-process MCP `Server` over Streamable HTTP on `127.0.0.1:0`.

The `@modelcontextprotocol/sdk` exposes `Server` from `@modelcontextprotocol/sdk/server/index.js` and `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk/server/streamableHttp.js`. The transport handles request/response delegation; we host it on a Node `http.Server`.

**Files:**
- Create: `test/helpers/fake-mcp-server.ts`
- Create: `test/helpers/fake-mcp-server.smoke.test.ts`

- [ ] **Step 1: Implement the fake server helper**

`test/helpers/fake-mcp-server.ts`:

```ts
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

export type FakeToolImpl = (args: Record<string, unknown>) => Promise<{
  isError?: boolean;
  content: Array<{ type: "text"; text: string } | Record<string, unknown>>;
}>;

export type FakeMcpServer = {
  url: string;
  registerTool: (tool: Tool, impl: FakeToolImpl) => void;
  close: () => Promise<void>;
};

export async function startFakeMcpServer(name = "fake-mcp"): Promise<FakeMcpServer> {
  const tools = new Map<string, { tool: Tool; impl: FakeToolImpl }>();

  const server = new Server(
    { name, version: "0.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: Array.from(tools.values()).map((t) => t.tool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const entry = tools.get(req.params.name);
    if (!entry) {
      return {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${req.params.name}` }],
      };
    }
    return entry.impl((req.params.arguments ?? {}) as Record<string, unknown>);
  });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless mode: one shared transport
  });
  await server.connect(transport);

  const http: HttpServer = createServer(async (req, res) => {
    try {
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String((err as Error).message));
    }
  });

  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const addr = http.address();
  if (!addr || typeof addr === "string") {
    throw new Error("fake mcp server failed to bind");
  }
  const url = `http://127.0.0.1:${addr.port}/mcp`;

  return {
    url,
    registerTool(tool, impl) {
      tools.set(tool.name, { tool, impl });
    },
    async close() {
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await transport.close();
      await server.close();
    },
  };
}
```

- [ ] **Step 2: Write a smoke test that connects an MCP `Client` to the fake server**

`test/helpers/fake-mcp-server.smoke.test.ts`:

```ts
import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startFakeMcpServer, type FakeMcpServer } from "./fake-mcp-server.js";

let server: FakeMcpServer | null = null;
afterEach(async () => {
  if (server) {
    await server.close();
    server = null;
  }
});

describe("fake mcp server", () => {
  it("lets a real MCP client list and call tools", async () => {
    server = await startFakeMcpServer();
    server.registerTool(
      {
        name: "echo",
        description: "echoes its input",
        inputSchema: {
          type: "object",
          properties: { msg: { type: "string" } },
          required: ["msg"],
        },
      },
      async (args) => ({
        content: [{ type: "text", text: `got: ${args.msg}` }],
      }),
    );

    const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(server.url));
    await client.connect(transport);

    const list = await client.listTools();
    expect(list.tools.map((t) => t.name)).toEqual(["echo"]);

    const result = await client.callTool({ name: "echo", arguments: { msg: "hi" } });
    expect(result.content).toEqual([{ type: "text", text: "got: hi" }]);

    await client.close();
  });
});
```

- [ ] **Step 3: Run the smoke test to verify the helper works end-to-end**

Run: `npm test -- fake-mcp-server.smoke`
Expected: PASS.

If it fails, the most likely cause is a mismatch with the installed `@modelcontextprotocol/sdk` API surface (e.g. `StreamableHTTPServerTransport` constructor options, or the `sessionIdGenerator` option name). Inspect `node_modules/@modelcontextprotocol/sdk/dist/esm/server/streamableHttp.d.ts` and adjust the constructor call. Do **not** mock around the issue — the fake server must be a real MCP server.

- [ ] **Step 4: Commit**

```bash
git add test/helpers/fake-mcp-server.ts test/helpers/fake-mcp-server.smoke.test.ts
git commit -m "test: in-process MCP server helper bound to 127.0.0.1:0"
```

---

## Task 5: McpPool — connect, listing, getOllamaTools

**Files:**
- Create: `src/mcp-pool.ts`
- Create: `test/mcp-pool.test.ts`

- [ ] **Step 1: Write the failing test**

`test/mcp-pool.test.ts`:

```ts
import { describe, it, expect, afterEach, vi } from "vitest";
import { McpPool } from "../src/mcp-pool.js";
import { startFakeMcpServer, type FakeMcpServer } from "./helpers/fake-mcp-server.js";

const servers: FakeMcpServer[] = [];
let pool: McpPool | null = null;

afterEach(async () => {
  if (pool) await pool.close();
  pool = null;
  while (servers.length) await servers.pop()!.close();
});

async function makeServer() {
  const s = await startFakeMcpServer();
  servers.push(s);
  return s;
}

describe("McpPool — connect & list", () => {
  it("connects to a healthy server and exposes namespaced tools to ollama", async () => {
    const s = await makeServer();
    s.registerTool(
      {
        name: "get_weather",
        description: "weather lookup",
        inputSchema: { type: "object", properties: { city: { type: "string" } } },
      },
      async () => ({ content: [{ type: "text", text: "sunny" }] }),
    );
    pool = await McpPool.connect([{ name: "weather", url: s.url }]);

    const tools = pool.getOllamaTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      type: "function",
      function: {
        name: "weather__get_weather",
        description: "weather lookup",
        parameters: { type: "object", properties: { city: { type: "string" } } },
      },
    });

    const summaries = pool.getServers();
    expect(summaries).toEqual([
      expect.objectContaining({ name: "weather", status: "ok", toolCount: 1 }),
    ]);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- mcp-pool`
Expected: FAIL — `Cannot find module '../src/mcp-pool.js'`.

- [ ] **Step 3: Implement the connect + listing slice of `src/mcp-pool.ts`**

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ServerConfig } from "./config.js";
import * as ui from "./ui.js";

export type ToolMeta = {
  client: Client;
  serverName: string;
  originalName: string;
  description?: string;
  schema: unknown;
};

export type OllamaTool = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: unknown;
  };
};

export type ServerEntry = {
  name: string;
  status: "ok" | "failed";
  toolCount: number;
  failure?: string;
  tools: ToolMeta[];
};

export class McpPool {
  private constructor(
    private byNamespaced: Map<string, ToolMeta>,
    private servers: ServerEntry[],
    private clients: Client[],
  ) {}

  static async connect(configs: ServerConfig[]): Promise<McpPool> {
    const byNamespaced = new Map<string, ToolMeta>();
    const servers: ServerEntry[] = [];
    const clients: Client[] = [];

    const results = await Promise.allSettled(
      configs.map((cfg) => connectOne(cfg)),
    );

    results.forEach((res, i) => {
      const cfg = configs[i]!;
      if (res.status === "rejected") {
        const reason = res.reason instanceof Error ? res.reason.message : String(res.reason);
        ui.printWarning(`mcp server '${cfg.name}' failed to connect: ${reason}`);
        servers.push({ name: cfg.name, status: "failed", toolCount: 0, failure: reason, tools: [] });
        return;
      }
      const { client, tools } = res.value;
      clients.push(client);
      const metas: ToolMeta[] = [];
      for (const t of tools) {
        const namespaced = `${cfg.name}__${t.name}`;
        const meta: ToolMeta = {
          client,
          serverName: cfg.name,
          originalName: t.name,
          description: t.description,
          schema: t.inputSchema,
        };
        if (byNamespaced.has(namespaced)) {
          ui.printWarning(`duplicate tool '${namespaced}' — keeping first`);
          continue;
        }
        byNamespaced.set(namespaced, meta);
        metas.push(meta);
      }
      servers.push({
        name: cfg.name,
        status: "ok",
        toolCount: metas.length,
        tools: metas,
      });
    });

    return new McpPool(byNamespaced, servers, clients);
  }

  getOllamaTools(): OllamaTool[] {
    const out: OllamaTool[] = [];
    for (const [namespaced, meta] of this.byNamespaced) {
      out.push({
        type: "function",
        function: {
          name: namespaced,
          description: meta.description,
          parameters: meta.schema,
        },
      });
    }
    return out;
  }

  getServers(): ServerEntry[] {
    return this.servers;
  }

  async close(): Promise<void> {
    const closeResults = await Promise.allSettled(this.clients.map((c) => c.close()));
    closeResults.forEach((r, i) => {
      if (r.status === "rejected") {
        ui.printWarning(`error closing mcp client #${i}: ${(r.reason as Error).message}`);
      }
    });
    this.clients = [];
    this.byNamespaced.clear();
  }
}

async function connectOne(cfg: ServerConfig): Promise<{
  client: Client;
  tools: Array<{ name: string; description?: string; inputSchema: unknown }>;
}> {
  const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
    requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
  });
  const client = new Client({ name: "skadi", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  const list = await client.listTools();
  return {
    client,
    tools: list.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- mcp-pool`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/mcp-pool.ts test/mcp-pool.test.ts
git commit -m "feat(mcp): connect to MCP servers and expose namespaced tools"
```

---

## Task 6: McpPool — dispatch

**Files:**
- Modify: `src/mcp-pool.ts` (add `dispatch` method)
- Modify: `test/mcp-pool.test.ts` (add cases)

- [ ] **Step 1: Add dispatch test cases**

Append to `test/mcp-pool.test.ts` (inside the same file, new `describe` block):

```ts
describe("McpPool — dispatch", () => {
  it("routes calls to the right server based on the namespace prefix", async () => {
    const a = await makeServer();
    const b = await makeServer();
    a.registerTool(
      { name: "ping", description: "", inputSchema: { type: "object" } },
      async () => ({ content: [{ type: "text", text: "from-a" }] }),
    );
    b.registerTool(
      { name: "ping", description: "", inputSchema: { type: "object" } },
      async () => ({ content: [{ type: "text", text: "from-b" }] }),
    );

    pool = await McpPool.connect([
      { name: "alpha", url: a.url },
      { name: "beta", url: b.url },
    ]);

    const ra = await pool.dispatch("alpha__ping", {});
    const rb = await pool.dispatch("beta__ping", {});
    expect(ra.content).toEqual([{ type: "text", text: "from-a" }]);
    expect(rb.content).toEqual([{ type: "text", text: "from-b" }]);
  });

  it("returns isError when the namespaced tool is unknown", async () => {
    const s = await makeServer();
    pool = await McpPool.connect([{ name: "x", url: s.url }]);
    const r = await pool.dispatch("x__nope", {});
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/unknown tool/);
  });

  it("returns isError when the underlying call throws", async () => {
    const s = await makeServer();
    s.registerTool(
      { name: "boom", description: "", inputSchema: { type: "object" } },
      async () => {
        throw new Error("kaboom");
      },
    );
    pool = await McpPool.connect([{ name: "x", url: s.url }]);
    const r = await pool.dispatch("x__boom", {});
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toMatch(/kaboom|tool error/);
  });
});
```

- [ ] **Step 2: Run the new tests to verify they fail**

Run: `npm test -- mcp-pool`
Expected: FAIL — `pool.dispatch is not a function`.

- [ ] **Step 3: Implement `dispatch`**

In `src/mcp-pool.ts`, add this method to `McpPool`:

```ts
  async dispatch(
    namespacedName: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; content: Array<{ type: string; [k: string]: unknown }> }> {
    const meta = this.byNamespaced.get(namespacedName);
    if (!meta) {
      return {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${namespacedName}` }],
      };
    }
    try {
      const r = await meta.client.callTool({
        name: meta.originalName,
        arguments: args,
      });
      return r as { isError?: boolean; content: Array<{ type: string; [k: string]: unknown }> };
    } catch (err) {
      return {
        isError: true,
        content: [
          { type: "text", text: `tool error: ${(err as Error).message ?? String(err)}` },
        ],
      };
    }
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test -- mcp-pool`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/mcp-pool.ts test/mcp-pool.test.ts
git commit -m "feat(mcp): dispatch tools by namespaced name with error wrapping"
```

---

## Task 7: McpPool — partial connect failure & idempotent close

**Files:**
- Modify: `test/mcp-pool.test.ts` (add cases)
- Possibly modify: `src/mcp-pool.ts` (only if a test reveals a gap; expected to be already correct)

- [ ] **Step 1: Add tests**

Append to `test/mcp-pool.test.ts` (the `vi` import was already pulled in by Task 5's import line):

```ts
describe("McpPool — failure handling", () => {
  it("warns and drops a server that fails to connect, keeps healthy ones", async () => {
    const warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const healthy = await makeServer();
    healthy.registerTool(
      { name: "ok", description: "", inputSchema: { type: "object" } },
      async () => ({ content: [{ type: "text", text: "yes" }] }),
    );

    pool = await McpPool.connect([
      { name: "good", url: healthy.url },
      { name: "bad", url: "http://127.0.0.1:1/nope" }, // port 1 will refuse
    ]);

    const summaries = pool.getServers();
    expect(summaries.find((s) => s.name === "good")?.status).toBe("ok");
    expect(summaries.find((s) => s.name === "bad")?.status).toBe("failed");

    const r = await pool.dispatch("good__ok", {});
    expect(r.isError).toBeFalsy();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("close() can be called twice without throwing", async () => {
    const s = await makeServer();
    pool = await McpPool.connect([{ name: "x", url: s.url }]);
    await pool.close();
    await expect(pool.close()).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the tests**

Run: `npm test -- mcp-pool`
Expected: PASS, 6 tests total. If the second `close()` call fails because internal state is already cleared, harden `close()` to be idempotent (it should be already, since the loop runs over an empty array on the second call).

- [ ] **Step 3: Commit**

```bash
git add test/mcp-pool.test.ts
git commit -m "test(mcp): partial connect failure stays warning-only and close is idempotent"
```

---

## Task 8: Fake Ollama helper (`test/helpers/fake-ollama.ts`)

The chat loop talks to the `ollama` JS client through these methods:

- `chat({ stream: false, ... })` returns `{ message: { role, content, tool_calls? } }`.
- `chat({ stream: true, ... })` returns an `AsyncIterable<{ message: { content?: string }, done?: boolean }>`.

We build a stub that lets each test push one or more canned responses onto a queue. The chat loop consumes them in order.

**Files:**
- Create: `test/helpers/fake-ollama.ts`
- Create: `test/helpers/fake-ollama.smoke.test.ts`

- [ ] **Step 1: Implement the fake**

`test/helpers/fake-ollama.ts`:

```ts
export type FakeMessage = {
  role: "assistant";
  content: string;
  tool_calls?: Array<{
    function: { name: string; arguments: Record<string, unknown> };
  }>;
};

export type FakeNonStreamResponse = { message: FakeMessage };
export type FakeStreamChunk = { message: { content: string }; done?: boolean };

export type FakeChatCall = {
  stream: boolean;
  messages: unknown[];
  tools?: unknown[];
  options?: unknown;
};

export class FakeOllama {
  readonly calls: FakeChatCall[] = [];
  private nonStreamQueue: FakeNonStreamResponse[] = [];
  private streamQueue: FakeStreamChunk[][] = [];

  enqueueNonStream(msg: FakeMessage): void {
    this.nonStreamQueue.push({ message: msg });
  }

  enqueueStream(chunks: FakeStreamChunk[]): void {
    this.streamQueue.push(chunks);
  }

  // Matches the subset of the ollama JS client we use.
  chat(opts: { stream: boolean; messages: unknown[]; tools?: unknown[]; options?: unknown }):
    | Promise<FakeNonStreamResponse>
    | AsyncIterable<FakeStreamChunk> {
    this.calls.push({
      stream: opts.stream,
      messages: structuredClone(opts.messages),
      tools: opts.tools ? structuredClone(opts.tools) : undefined,
      options: opts.options ? structuredClone(opts.options) : undefined,
    });

    if (opts.stream) {
      const chunks = this.streamQueue.shift();
      if (!chunks) throw new Error("FakeOllama: stream queue empty");
      return (async function* () {
        for (const c of chunks) yield c;
      })();
    }

    const r = this.nonStreamQueue.shift();
    if (!r) throw new Error("FakeOllama: non-stream queue empty");
    return Promise.resolve(r);
  }
}
```

- [ ] **Step 2: Smoke test the fake**

`test/helpers/fake-ollama.smoke.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { FakeOllama } from "./fake-ollama.js";

describe("FakeOllama", () => {
  it("returns queued non-stream responses in order", async () => {
    const f = new FakeOllama();
    f.enqueueNonStream({ role: "assistant", content: "hi" });
    f.enqueueNonStream({ role: "assistant", content: "bye" });
    const a = await (f.chat({ stream: false, messages: [] }) as Promise<{ message: { content: string } }>);
    const b = await (f.chat({ stream: false, messages: [] }) as Promise<{ message: { content: string } }>);
    expect(a.message.content).toBe("hi");
    expect(b.message.content).toBe("bye");
    expect(f.calls).toHaveLength(2);
  });

  it("yields queued stream chunks", async () => {
    const f = new FakeOllama();
    f.enqueueStream([
      { message: { content: "hel" } },
      { message: { content: "lo" }, done: true },
    ]);
    const out: string[] = [];
    for await (const c of f.chat({ stream: true, messages: [] }) as AsyncIterable<{ message: { content: string } }>) {
      out.push(c.message.content);
    }
    expect(out.join("")).toBe("hello");
  });
});
```

- [ ] **Step 3: Run the smoke test**

Run: `npm test -- fake-ollama.smoke`
Expected: PASS, 2 tests.

- [ ] **Step 4: Commit**

```bash
git add test/helpers/fake-ollama.ts test/helpers/fake-ollama.smoke.test.ts
git commit -m "test: stub ollama client matching the chat() shape we use"
```

---

## Task 9: Chat loop core — zero-tool turn

Now we extend `src/chat.ts` with `runTurn` and the `ChatContext` type. This task only covers the no-tool-calls path.

**Files:**
- Modify: `src/chat.ts`
- Create: `test/chat.test.ts`

- [ ] **Step 1: Write the failing test**

`test/chat.test.ts`:

```ts
import { describe, it, expect, afterEach, vi } from "vitest";
import { runTurn, type ChatContext, type Message } from "../src/chat.js";
import { McpPool } from "../src/mcp-pool.js";
import { startFakeMcpServer, type FakeMcpServer } from "./helpers/fake-mcp-server.js";
import { FakeOllama } from "./helpers/fake-ollama.js";

const servers: FakeMcpServer[] = [];
let pool: McpPool | null = null;

afterEach(async () => {
  if (pool) await pool.close();
  pool = null;
  while (servers.length) await servers.pop()!.close();
});

async function emptyPool(): Promise<McpPool> {
  // No servers configured; pool exposes zero tools.
  return McpPool.connect([]);
}

function ctxFor(ollama: FakeOllama, p: McpPool, history: Message[] = []): ChatContext {
  return {
    ollama: ollama as unknown as ChatContext["ollama"],
    model: "test-model",
    options: undefined,
    pool: p,
    history,
    maxToolIterations: 5,
    toolResultMaxChars: 200,
  };
}

describe("runTurn — zero-tool turn", () => {
  it("appends user message, asks ollama, streams the final reply, appends assistant", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const ollama = new FakeOllama();
    // Iteration 1: assistant final answer (no tool_calls).
    ollama.enqueueNonStream({ role: "assistant", content: "hello world" });
    // Streamed re-issue.
    ollama.enqueueStream([
      { message: { content: "hello " } },
      { message: { content: "world" }, done: true },
    ]);

    pool = await emptyPool();
    const history: Message[] = [];
    const ctx = ctxFor(ollama, pool, history);

    await runTurn("hi", ctx);

    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ role: "user", content: "hi" });
    expect(history[1]).toMatchObject({ role: "assistant", content: "hello world" });

    // Two ollama calls: first non-stream, then stream.
    expect(ollama.calls.map((c) => c.stream)).toEqual([false, true]);
    stdoutSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- chat.test`
Expected: FAIL — `runTurn` does not exist.

- [ ] **Step 3: Extend `src/chat.ts` with the loop**

Append to `src/chat.ts`:

```ts
import type { Ollama } from "ollama";
import type { McpPool, OllamaTool } from "./mcp-pool.js";
import * as ui from "./ui.js";

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] }
  | { role: "tool"; content: string };

export type AssistantToolCall = {
  function: { name: string; arguments: Record<string, unknown> };
};

export type ChatContext = {
  ollama: Ollama;
  model: string;
  options?: Record<string, unknown>;
  pool: McpPool;
  history: Message[];
  maxToolIterations: number;
  toolResultMaxChars: number;
};

export async function runTurn(userText: string, ctx: ChatContext): Promise<void> {
  const rollbackPoint = ctx.history.length;
  ctx.history.push({ role: "user", content: userText });

  let final: { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] } | null = null;

  try {
    for (let i = 0; i < ctx.maxToolIterations; i++) {
      const tools: OllamaTool[] = ctx.pool.getOllamaTools();
      const res = (await ctx.ollama.chat({
        model: ctx.model,
        messages: ctx.history as unknown as Message[],
        tools: tools.length ? tools : undefined,
        options: ctx.options,
        stream: false,
      })) as { message: { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] } };

      const msg = res.message;
      ctx.history.push({ role: "assistant", content: msg.content, tool_calls: msg.tool_calls });

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          const args = call.function.arguments;
          ui.renderToolCall(call.function.name, args, ctx.toolResultMaxChars);
          const result = await ctx.pool.dispatch(call.function.name, args);
          const text = stringifyToolResult(result);
          ui.renderToolResult(text, ctx.toolResultMaxChars);
          ctx.history.push({ role: "tool", content: text });
        }
        continue;
      }

      final = ctx.history[ctx.history.length - 1] as typeof final;
      ctx.history.pop();
      break;
    }

    if (!final) {
      ui.printError("max tool iterations reached");
      ctx.history.length = rollbackPoint;
      return;
    }

    ui.printAssistantPrefix();
    let streamed = "";
    const stream = (await ctx.ollama.chat({
      model: ctx.model,
      messages: ctx.history as unknown as Message[],
      tools: ctx.pool.getOllamaTools().length ? ctx.pool.getOllamaTools() : undefined,
      options: ctx.options,
      stream: true,
    })) as AsyncIterable<{ message: { content?: string }; done?: boolean }>;

    for await (const chunk of stream) {
      const piece = chunk.message?.content ?? "";
      if (piece) {
        streamed += piece;
        ui.printAssistantChunk(piece);
      }
    }
    ui.printAssistantEnd();

    ctx.history.push({ role: "assistant", content: streamed });
  } catch (err) {
    ui.printError((err as Error).message ?? String(err));
    ctx.history.length = rollbackPoint;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- chat.test`
Expected: PASS, 1 test.

- [ ] **Step 5: Commit**

```bash
git add src/chat.ts test/chat.test.ts
git commit -m "feat(chat): runTurn for zero-tool turn with streamed final answer"
```

---

## Task 10: Chat loop — single tool call

**Files:**
- Modify: `test/chat.test.ts` (append cases)

The implementation already supports tool calls; we just need to assert the behaviour with real MCP roundtrips.

- [ ] **Step 1: Add the test**

Append to `test/chat.test.ts`:

```ts
async function poolWith(...register: Array<(s: FakeMcpServer) => void>): Promise<McpPool> {
  const cfgs = [];
  for (let i = 0; i < register.length; i++) {
    const s = await startFakeMcpServer(`fake-${i}`);
    servers.push(s);
    register[i]!(s);
    cfgs.push({ name: `srv${i}`, url: s.url });
  }
  return McpPool.connect(cfgs);
}

describe("runTurn — single tool call", () => {
  it("dispatches the tool, appends the result, then streams the final answer", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await poolWith((s) => {
      s.registerTool(
        {
          name: "get_weather",
          description: "weather",
          inputSchema: { type: "object", properties: { city: { type: "string" } } },
        },
        async (args) => ({ content: [{ type: "text", text: `sunny in ${args.city}` }] }),
      );
    });

    const ollama = new FakeOllama();
    // Iteration 1: assistant requests a tool.
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [
        { function: { name: "srv0__get_weather", arguments: { city: "Berlin" } } },
      ],
    });
    // Iteration 2: assistant final answer.
    ollama.enqueueNonStream({ role: "assistant", content: "It's sunny in Berlin." });
    // Streamed re-issue of the final answer.
    ollama.enqueueStream([{ message: { content: "It's sunny in Berlin." }, done: true }]);

    const history: Message[] = [];
    await runTurn("weather in Berlin?", ctxFor(ollama, pool, history));

    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(history[2]).toMatchObject({ role: "tool", content: "sunny in Berlin" });
    expect(history[3]).toMatchObject({ role: "assistant", content: "It's sunny in Berlin." });

    stdoutSpy.mockRestore();
  });

  it("does not re-parse arguments — they are already an object", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let received: unknown = null;
    pool = await poolWith((s) => {
      s.registerTool(
        {
          name: "echo",
          description: "",
          inputSchema: { type: "object", properties: { v: { type: "string" } } },
        },
        async (args) => {
          received = args;
          return { content: [{ type: "text", text: "ok" }] };
        },
      );
    });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "srv0__echo", arguments: { v: "hello" } } }],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "done" });
    ollama.enqueueStream([{ message: { content: "done" }, done: true }]);

    await runTurn("echo hello", ctxFor(ollama, pool, []));
    expect(received).toEqual({ v: "hello" });
    stdoutSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run the tests**

Run: `npm test -- chat.test`
Expected: PASS, 3 tests.

- [ ] **Step 3: Commit**

```bash
git add test/chat.test.ts
git commit -m "test(chat): single tool call dispatches and re-streams final answer"
```

---

## Task 11: Chat loop — multi-tool, errors, rollback

**Files:**
- Modify: `test/chat.test.ts` (append cases)

- [ ] **Step 1: Add tests for multi-call, tool error, and iteration cap**

Append to `test/chat.test.ts`:

```ts
describe("runTurn — multi-tool, errors, cap", () => {
  it("dispatches multiple tool calls in order from a single assistant message", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await poolWith(
      (s) =>
        s.registerTool(
          { name: "a", description: "", inputSchema: { type: "object" } },
          async () => ({ content: [{ type: "text", text: "A" }] }),
        ),
      (s) =>
        s.registerTool(
          { name: "b", description: "", inputSchema: { type: "object" } },
          async () => ({ content: [{ type: "text", text: "B" }] }),
        ),
    );

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [
        { function: { name: "srv0__a", arguments: {} } },
        { function: { name: "srv1__b", arguments: {} } },
      ],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "done" });
    ollama.enqueueStream([{ message: { content: "done" }, done: true }]);

    const history: Message[] = [];
    await runTurn("call both", ctxFor(ollama, pool, history));

    expect(history.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool", "assistant"]);
    expect((history[2] as { content: string }).content).toBe("A");
    expect((history[3] as { content: string }).content).toBe("B");
    stdoutSpy.mockRestore();
  });

  it("propagates tool errors to the model as a tool message prefixed with 'Error: '", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await poolWith((s) =>
      s.registerTool(
        { name: "explode", description: "", inputSchema: { type: "object" } },
        async () => {
          throw new Error("kaboom");
        },
      ),
    );

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "srv0__explode", arguments: {} } }],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "I failed but I'm OK now." });
    ollama.enqueueStream([{ message: { content: "ok" }, done: true }]);

    const history: Message[] = [];
    await runTurn("blow up", ctxFor(ollama, pool, history));

    expect((history[2] as { content: string }).content).toMatch(/^Error: .*kaboom|tool error/);
    stdoutSpy.mockRestore();
  });

  it("hits the iteration cap, prints an error, and rolls history back", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await poolWith((s) =>
      s.registerTool(
        { name: "loop", description: "", inputSchema: { type: "object" } },
        async () => ({ content: [{ type: "text", text: "again" }] }),
      ),
    );

    const ollama = new FakeOllama();
    // Always request the same tool — model never finalizes.
    for (let i = 0; i < 3; i++) {
      ollama.enqueueNonStream({
        role: "assistant",
        content: "",
        tool_calls: [{ function: { name: "srv0__loop", arguments: {} } }],
      });
    }

    const history: Message[] = [];
    await runTurn("loop forever", {
      ...ctxFor(ollama, pool, history),
      maxToolIterations: 2,
    });

    expect(history).toEqual([]); // rolled back to pre-turn (which was empty)
    expect(stderrSpy).toHaveBeenCalled();
    stderrSpy.mockRestore();
    stdoutSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run the tests**

Run: `npm test -- chat.test`
Expected: PASS, 6 tests.

- [ ] **Step 3: Commit**

```bash
git add test/chat.test.ts
git commit -m "test(chat): multi-tool dispatch, tool errors, iteration cap rollback"
```

---

## Task 12: REPL & entry point — startup + non-interactive plumbing

The REPL is wired in two halves so we can verify the bits that don't need a TTY:

- This task: arg parsing, `loadConfig`, building the pool + ollama, and `--help`.
- Next task: the readline loop and slash commands.

**Files:**
- Create: `src/index.ts`
- Create: `test/index-args.test.ts`

- [ ] **Step 1: Write a test for the arg parser**

`test/index-args.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { parseArgs, formatHelp } from "../src/index.js";

describe("parseArgs", () => {
  it("defaults to ./config.yaml", () => {
    expect(parseArgs([])).toEqual({ kind: "run", configPath: "./config.yaml" });
  });

  it("accepts --config <path>", () => {
    expect(parseArgs(["--config", "x.yaml"])).toEqual({ kind: "run", configPath: "x.yaml" });
  });

  it("accepts -c <path>", () => {
    expect(parseArgs(["-c", "y.yaml"])).toEqual({ kind: "run", configPath: "y.yaml" });
  });

  it("accepts --help and -h", () => {
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["-h"])).toEqual({ kind: "help" });
  });

  it("rejects unknown flags", () => {
    expect(parseArgs(["--what"]).kind).toBe("error");
  });

  it("rejects --config with no value", () => {
    expect(parseArgs(["--config"]).kind).toBe("error");
  });
});

describe("formatHelp", () => {
  it("mentions the slash commands and --config", () => {
    const help = formatHelp();
    expect(help).toMatch(/--config/);
    expect(help).toMatch(/\/exit/);
    expect(help).toMatch(/\/clear/);
    expect(help).toMatch(/\/tools/);
    expect(help).toMatch(/\/help/);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- index-args`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/index.ts` (arg parser + main; REPL stub)**

```ts
#!/usr/bin/env node
import { Ollama } from "ollama";
import { loadConfig, ConfigError } from "./config.js";
import { McpPool } from "./mcp-pool.js";
import * as ui from "./ui.js";
import { runRepl } from "./index-repl.js";

export type ParsedArgs =
  | { kind: "run"; configPath: string }
  | { kind: "help" }
  | { kind: "error"; message: string };

export function parseArgs(argv: string[]): ParsedArgs {
  let configPath = "./config.yaml";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return { kind: "help" };
    if (a === "--config" || a === "-c") {
      const v = argv[i + 1];
      if (!v) return { kind: "error", message: `${a} requires a path` };
      configPath = v;
      i++;
      continue;
    }
    return { kind: "error", message: `unknown argument: ${a}` };
  }
  return { kind: "run", configPath };
}

export function formatHelp(): string {
  return [
    "skadi — console MCP chat client",
    "",
    "Usage:",
    "  npm start                       # uses ./config.yaml",
    "  npm start -- --config foo.yaml",
    "",
    "Options:",
    "  -c, --config <path>   path to YAML config (default ./config.yaml)",
    "  -h, --help            show this help",
    "",
    "Slash commands inside the REPL:",
    "  /exit    quit",
    "  /clear   reset history (re-seeds system prompt if configured)",
    "  /tools   list tools grouped by server",
    "  /help    show this command list",
    "",
  ].join("\n");
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    process.stdout.write(formatHelp());
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(parsed.message + "\n\n" + formatHelp());
    return 1;
  }

  let config;
  try {
    config = loadConfig(parsed.configPath);
  } catch (err) {
    if (err instanceof ConfigError) {
      ui.printError(err.message);
    } else {
      ui.printError((err as Error).message ?? String(err));
    }
    return 1;
  }

  const pool = await McpPool.connect(config.mcp_servers);
  ui.printBanner({
    model: config.ollama.model,
    host: config.ollama.host,
    servers: pool.getServers().map((s) => ({
      name: s.name,
      status: s.status,
      toolCount: s.toolCount,
      failure: s.failure,
    })),
  });

  const ollama = new Ollama({ host: config.ollama.host });
  await runRepl({ config, pool, ollama });
  return 0;
}

// Only run when invoked as the entry point.
const isEntry = import.meta.url === `file://${process.argv[1]}`;
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      ui.printError((err as Error).message ?? String(err));
      process.exit(1);
    },
  );
}
```

We split the REPL into `src/index-repl.ts` so `index.ts` stays testable without dragging in readline. Create a stub `src/index-repl.ts` for now:

```ts
import type { Config } from "./config.js";
import type { McpPool } from "./mcp-pool.js";
import type { Ollama } from "ollama";

export async function runRepl(_args: { config: Config; pool: McpPool; ollama: Ollama }): Promise<void> {
  // Implemented in the next task.
  throw new Error("runRepl not yet implemented");
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- index-args`
Expected: PASS, 7 tests.

- [ ] **Step 5: Sanity-check `--help` end-to-end**

Run: `npx tsx src/index.ts --help`
Expected: prints the help text from `formatHelp()` to stdout, exits 0.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts src/index-repl.ts test/index-args.test.ts
git commit -m "feat(cli): arg parser, help text, and main wiring (REPL stubbed)"
```

---

## Task 13: REPL loop & slash commands (`src/index-repl.ts`)

**Files:**
- Modify: `src/index-repl.ts`
- Create: `test/repl-slash.test.ts`

The readline loop itself is hard to unit-test cleanly, so we extract slash-command dispatch into a pure async function `handleSlash` that we test directly. The readline glue is exercised by the manual acceptance test (Task 15).

- [ ] **Step 1: Write tests for the slash dispatcher**

`test/repl-slash.test.ts`:

```ts
import { describe, it, expect, afterEach, vi } from "vitest";
import { handleSlash, type ReplState } from "../src/index-repl.js";
import { McpPool } from "../src/mcp-pool.js";
import { startFakeMcpServer, type FakeMcpServer } from "./helpers/fake-mcp-server.js";
import type { Message } from "../src/chat.js";

const servers: FakeMcpServer[] = [];
let pool: McpPool | null = null;

afterEach(async () => {
  if (pool) await pool.close();
  pool = null;
  while (servers.length) await servers.pop()!.close();
});

async function makePool(): Promise<McpPool> {
  const s = await startFakeMcpServer();
  servers.push(s);
  s.registerTool(
    { name: "ping", description: "ping the server", inputSchema: { type: "object" } },
    async () => ({ content: [{ type: "text", text: "pong" }] }),
  );
  return McpPool.connect([{ name: "demo", url: s.url }]);
}

function freshState(history: Message[] = [], systemPrompt?: string): ReplState {
  return { history, systemPrompt };
}

describe("handleSlash", () => {
  it("/exit returns 'exit'", async () => {
    pool = await makePool();
    const r = await handleSlash("/exit", { state: freshState(), pool });
    expect(r).toBe("exit");
  });

  it("/clear empties history", async () => {
    pool = await makePool();
    const state = freshState([{ role: "user", content: "x" }]);
    const r = await handleSlash("/clear", { state, pool });
    expect(r).toBe("continue");
    expect(state.history).toEqual([]);
  });

  it("/clear re-seeds the system prompt when configured", async () => {
    pool = await makePool();
    const state = freshState(
      [{ role: "user", content: "x" }],
      "you are skadi",
    );
    await handleSlash("/clear", { state, pool });
    expect(state.history).toEqual([{ role: "system", content: "you are skadi" }]);
  });

  it("/tools lists tools grouped by server", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await makePool();
    await handleSlash("/tools", { state: freshState(), pool });
    const printed = out.mock.calls.map((c) => String(c[0])).join("");
    expect(printed).toMatch(/demo/);
    expect(printed).toMatch(/ping/);
    out.mockRestore();
  });

  it("/help lists the four commands", async () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await makePool();
    await handleSlash("/help", { state: freshState(), pool });
    const printed = out.mock.calls.map((c) => String(c[0])).join("");
    expect(printed).toMatch(/\/exit/);
    expect(printed).toMatch(/\/clear/);
    expect(printed).toMatch(/\/tools/);
    expect(printed).toMatch(/\/help/);
    out.mockRestore();
  });

  it("unknown /command reports an error", async () => {
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    pool = await makePool();
    const r = await handleSlash("/wat", { state: freshState(), pool });
    expect(r).toBe("continue");
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test -- repl-slash`
Expected: FAIL — `handleSlash` not exported.

- [ ] **Step 3: Implement `src/index-repl.ts`**

Replace the stub from Task 12:

```ts
import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import chalk from "chalk";
import { Ollama } from "ollama";
import type { Config } from "./config.js";
import type { McpPool } from "./mcp-pool.js";
import { runTurn, type Message } from "./chat.js";
import * as ui from "./ui.js";

export type ReplState = {
  history: Message[];
  systemPrompt?: string;
};

export type SlashContext = { state: ReplState; pool: McpPool };
export type SlashResult = "continue" | "exit";

export async function handleSlash(line: string, ctx: SlashContext): Promise<SlashResult> {
  const trimmed = line.trim();
  switch (trimmed) {
    case "/exit":
      return "exit";

    case "/clear":
      ctx.state.history = ctx.state.systemPrompt
        ? [{ role: "system", content: ctx.state.systemPrompt }]
        : [];
      return "continue";

    case "/tools":
      printTools(ctx.pool);
      return "continue";

    case "/help":
      printSlashHelp();
      return "continue";

    default:
      ui.printError(`unknown command: ${trimmed}`);
      return "continue";
  }
}

function printTools(pool: McpPool): void {
  const servers = pool.getServers();
  if (servers.length === 0) {
    process.stdout.write("(no servers connected)\n");
    return;
  }
  for (const s of servers) {
    process.stdout.write(chalk.bold(`${s.name}`) + ` (${s.status})\n`);
    if (s.tools.length === 0) {
      process.stdout.write("  (no tools)\n");
      continue;
    }
    for (const t of s.tools) {
      const desc = t.description ? ` — ${t.description}` : "";
      process.stdout.write(`  ${t.serverName}__${t.originalName}${desc}\n`);
    }
  }
}

function printSlashHelp(): void {
  const lines = [
    "/exit    quit the REPL",
    "/clear   reset conversation history",
    "/tools   list tools grouped by server",
    "/help    show this help",
  ];
  for (const l of lines) process.stdout.write(l + "\n");
}

export async function runRepl(args: { config: Config; pool: McpPool; ollama: Ollama }): Promise<void> {
  const { config, pool, ollama } = args;
  const state: ReplState = {
    history: config.ollama.system ? [{ role: "system", content: config.ollama.system }] : [],
    systemPrompt: config.ollama.system,
  };

  const rl = readline.createInterface({ input, output, prompt: chalk.cyan("you> ") });

  let closed = false;
  const teardown = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    rl.close();
    await pool.close();
  };

  process.on("SIGINT", () => {
    process.stdout.write("\n");
    teardown().finally(() => process.exit(0));
  });

  rl.prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) {
      rl.prompt();
      continue;
    }
    if (line.startsWith("/")) {
      const r = await handleSlash(line, { state, pool });
      if (r === "exit") break;
      rl.prompt();
      continue;
    }
    try {
      await runTurn(line, {
        ollama,
        model: config.ollama.model,
        options: config.ollama.options,
        pool,
        history: state.history,
        maxToolIterations: config.ollama.max_tool_iterations,
        toolResultMaxChars: config.ui.tool_result_max_chars,
      });
    } catch (err) {
      ui.printError((err as Error).message ?? String(err));
    }
    rl.prompt();
  }

  await teardown();
}
```

- [ ] **Step 4: Run the slash tests**

Run: `npm test -- repl-slash`
Expected: PASS, 6 tests.

- [ ] **Step 5: Run the full test suite**

Run: `npm test`
Expected: ALL PASS.

- [ ] **Step 6: Run the full type-check**

Run: `npm run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/index-repl.ts test/repl-slash.test.ts
git commit -m "feat(cli): readline REPL with slash commands and SIGINT teardown"
```

---

## Task 14: Example config & README

**Files:**
- Create: `config.example.yaml`
- Create: `README.md`

- [ ] **Step 1: Write `config.example.yaml`**

```yaml
# Skadi — console MCP chat client
# Copy this file to config.yaml and fill in the real values.
# Full schema reference: docs/superpowers/specs/2026-04-26-console-mcp-chat-client-design.md

ollama:
  # Where your local Ollama server is running.
  host: http://localhost:11434
  # The model to chat with — must already be pulled by `ollama pull <model>`.
  model: llama3.1
  # Optional system prompt. Re-seeded after /clear.
  # system: |
  #   You are a helpful assistant with access to tools.
  # Pass-through generation options for ollama.chat — anything the model accepts.
  options:
    temperature: 0.7
    num_ctx: 8192
  # Safety cap on the number of tool-call rounds per user turn.
  max_tool_iterations: 25

ui:
  # Truncate the dimmed tool-call trace at this many characters. 0 disables truncation.
  tool_result_max_chars: 200

# At least one MCP server is required. Each entry must have a unique `name`
# matching /^[a-zA-Z0-9_-]+$/ (no '__'). Tools are exposed to the model as
# `<name>__<tool_name>`.
mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
    headers:
      Authorization: Bearer replace-me
  - name: github
    url: https://example.com/mcp/github
```

- [ ] **Step 2: Write `README.md`**

```markdown
# skadi

Console MCP chat client — chat with a local Ollama model that can call tools from one or more HTTP-based MCP (Model Context Protocol) servers.

## Install

```bash
npm install
```

## Configure

Copy the example config and edit it:

```bash
cp config.example.yaml config.yaml
```

`config.yaml` is gitignored — safe place for auth tokens. Schema details are documented in `docs/superpowers/specs/2026-04-26-console-mcp-chat-client-design.md`.

Minimum config:

```yaml
ollama:
  host: http://localhost:11434
  model: llama3.1

mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
```

## Run

```bash
npm start                        # uses ./config.yaml
npm start -- --config foo.yaml   # custom config path
```

On startup you'll see a banner with the model in use and one line per MCP server (✓ ok / ✗ failed). Failed servers are warnings, not fatal.

## Slash commands

| Command  | Effect                                              |
| -------- | --------------------------------------------------- |
| `/exit`  | close all MCP connections and quit                  |
| `/clear` | reset conversation history (system prompt re-seeds) |
| `/tools` | list every available tool grouped by server         |
| `/help`  | show the command list                               |

`Ctrl+C` is treated the same as `/exit`.

## Develop

```bash
npm test         # run the vitest suite
npm run typecheck
```

The test suite spins up a real in-process MCP server on a random port and stubs the Ollama client, so no external services are needed.
```

- [ ] **Step 3: Commit**

```bash
git add config.example.yaml README.md
git commit -m "docs: example config and README"
```

---

## Task 15: End-to-end manual acceptance

This is the final gate from the spec (§11). It cannot be automated; the engineer runs through it once on a real machine with Ollama installed and at least one HTTP MCP server reachable.

**Files:** none modified.

- [ ] **Step 1: Confirm Ollama is reachable**

Run: `curl -s http://localhost:11434/api/tags | head -c 200`
Expected: a JSON response listing locally pulled models. If not, run `ollama serve` and `ollama pull llama3.1` (or your chosen model) first.

- [ ] **Step 2: Prepare a config with a real MCP server**

Edit `config.yaml` so `ollama.model` matches a model you actually have, and `mcp_servers` includes at least one reachable HTTP MCP server.

- [ ] **Step 3: Start the REPL**

Run: `npm start`
Expected:
- Banner shows your model and host.
- Each configured server appears as `✓ <name> (<N> tools)` (green) or `✗ <name> — failed: <reason>` (yellow).
- `you>` prompt appears.

- [ ] **Step 4: Verify `/tools`**

Type `/tools`.
Expected: one block per server with each tool listed as `<server>__<tool_name>` and its description.

- [ ] **Step 5: Verify natural-language tool listing**

Type: `what tools do you have?`
Expected: dimmed assistant reasoning if any (no tool calls expected for a question this simple), then a streamed `assistant>` response naming the tools and their purposes.

- [ ] **Step 6: Verify a real tool call**

Type a question that should trigger one of your tools (e.g. `what's the weather in Berlin?` if you have a weather MCP server).
Expected:
- A dimmed `→ <server>__<tool>({...args})` line.
- A dimmed truncated result line (≤ `ui.tool_result_max_chars`).
- A streamed final answer.
- The whole exchange ends back at the `you>` prompt.

- [ ] **Step 7: Verify `/clear`**

Type `/clear`, then ask a follow-up that depended on the previous context.
Expected: the model has no memory of the prior turns.

- [ ] **Step 8: Verify clean exit**

Press `Ctrl+C` (or type `/exit`).
Expected: the prompt disappears and the process exits 0 with no unhandled-promise warnings, no stranded sockets.

- [ ] **Step 9: If all eight checks pass, tag the version**

```bash
git tag v0.1.0
```

- [ ] **Step 10: Final commit (if there was anything)**

If the manual run revealed any small fixes, commit them now under a `fix:` prefix per change.

---

## Plan complete

Spec sections covered:

| Spec § | Coverage |
| --- | --- |
| §1 Configuration | Task 0 (deps), Task 2 (loader + tests), Task 14 (example config) |
| §2 MCP Pool | Tasks 4–7 |
| §3 Chat Loop | Tasks 3, 9–11 |
| §4 UI Helpers | Task 1 |
| §5 REPL & Entry | Tasks 12, 13 |
| §6 Error & Failure Matrix | Tasks 7, 11 (rollback, warnings, error wrapping) |
| §7 Streaming Decision | Task 9 (re-issue with stream:true) |
| §8 Iteration Cap & Error Rollback | Task 11 |
| §9 Testing Strategy | Tasks 1–13 (all unit/integration tests); fakes built in Tasks 4, 8 |
| §10 package.json shape | Task 0 |
| §11 Acceptance Test | Task 15 |
| §13 Implementation Notes | Embedded throughout (no JSON.parse on tool args, ESM imports with `.js`, etc.) |

# Console MCP Chat Client — Design

**Date:** 2026-04-26
**Status:** Approved for implementation planning

## Goal

A Node.js + TypeScript command-line REPL that lets a user chat with a local Ollama model. The model has access to tools provided by one or more **HTTP-based MCP (Model Context Protocol) servers**, configured through a YAML file. All Ollama settings (host, model, generation options, optional system prompt) are configurable through the same file.

The user-facing acceptance contract is in §11. This document captures the architecture, module boundaries, and decisions behind that contract.

## Non-Goals

- Stdio-based MCP servers (HTTP only).
- Persisting conversation history to disk.
- Authentication flows beyond static `headers` per MCP server.
- Multi-user / multi-session support.
- Retrying MCP server connections after startup failure.

## Stack

- Node.js + TypeScript, ESM (`"type": "module"`).
- `ollama` (official JS client).
- `@modelcontextprotocol/sdk` (`Client` + `StreamableHTTPClientTransport`).
- `yaml` for config parsing.
- `zod` for config validation.
- `chalk` for colored console output.
- `node:readline/promises` for input.
- `tsx` to run TypeScript directly via `npm start`.
- `vitest` for unit and integration tests.

## Project Layout

The project lives at the **skadi repo root**. There is no `chat-client/` wrapper directory.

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
│       ├── fake-mcp-server.ts   # in-process StreamableHTTP MCP server
│       └── fake-ollama.ts       # stub matching the ollama client shape
├── config.example.yaml
├── package.json
├── tsconfig.json
└── README.md
```

## 1. Configuration (`src/config.ts`)

### 1.1 File format

Default path: `./config.yaml`. Override with `--config <path>` CLI flag.

```yaml
ollama:
  host: http://localhost:11434
  model: llama3.1
  system: |                              # optional
    You are a helpful assistant with access to tools.
  options:                               # optional, pass-through to ollama
    temperature: 0.7
    num_ctx: 8192
  max_tool_iterations: 25                # optional, default 25

ui:                                      # optional block
  tool_result_max_chars: 200             # optional, default 200

mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
    headers:                             # optional
      Authorization: Bearer xxx
  - name: github
    url: https://example.com/mcp/github
```

### 1.2 Zod schema (authoritative)

```ts
const ConfigSchema = z.object({
  ollama: z.object({
    host: z.string().url(),
    model: z.string().min(1),
    system: z.string().optional(),
    options: z.record(z.unknown()).optional(),
    max_tool_iterations: z.number().int().positive().default(25),
  }),
  ui: z.object({
    tool_result_max_chars: z.number().int().nonnegative().default(200),
  }).default({ tool_result_max_chars: 200 }),
  mcp_servers: z.array(z.object({
    name: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    url: z.string().url(),
    headers: z.record(z.string()).optional(),
  })).min(1),
});
```

The `name` regex blocks names that would corrupt the `<server>__<tool>` namespacing scheme (e.g. names containing `__`, whitespace, or shell-special characters).

### 1.3 Failure modes

Each of the following maps to a single readable line on `stderr` and exit code `1`:

- File not found at the resolved path.
- YAML parse error (include the parser's line/column).
- Zod validation error (format the issue path and message; if multiple, print all).
- `mcp_servers` empty (caught by the `.min(1)` constraint).

There is no interactive recovery and no fallback config search path.

### 1.4 `config.example.yaml`

Ships at the repo root. Contains realistic placeholder values for every field, including two `mcp_servers` entries — one with `headers`, one without — and inline comments pointing readers to this spec for full schema details.

## 2. MCP Pool (`src/mcp-pool.ts`)

A single class `McpPool` owns all MCP connections.

### 2.1 Surface

```ts
type ToolMeta = {
  client: Client;          // MCP SDK client
  originalName: string;    // tool name as the server reports it
  schema: unknown;         // MCP inputSchema, passed through unchanged
  serverName: string;
  description?: string;
};

class McpPool {
  static async connect(servers: ServerConfig[]): Promise<McpPool>;
  getOllamaTools(): OllamaTool[];      // namespaced, ready for ollama.chat
  getServers(): ServerSummary[];        // for /tools and the banner
  async dispatch(namespacedName: string, args: object): Promise<ToolResult>;
  async close(): Promise<void>;
}
```

### 2.2 `connect`

- `Promise.allSettled` over the list. Each entry:
  1. Build `StreamableHTTPClientTransport` with the configured `url` and `headers`.
  2. Construct an MCP `Client` and `await client.connect(transport)`.
  3. `await client.listTools()`.
- A successful entry populates the namespaced tool map. A rejected entry produces a yellow warning written via `ui.printWarning` and is dropped from the pool. Startup continues.
- After all settle, an empty pool is **not fatal** — the REPL still starts, the banner reports `(0 tools)`, and the chat loop sends an empty `tools` array to Ollama.

### 2.3 Internal state

- `Map<string /* namespacedName */, ToolMeta>` — the dispatch lookup.
- `Map<string /* serverName */, { client, transport, tools: ToolMeta[] }>` — the rendering view used by `/tools` and `close()`.

Namespacing rule: `${serverName}__${originalName}`. Because `serverName` is regex-restricted (§1.2) and tool names from MCP servers are not allowed to contain `__` in our convention, collisions across servers are impossible. If two tools from the *same* server somehow share a name, the second one logs a warning and overwrites — this is a server bug, not a client concern.

### 2.4 `getOllamaTools`

Returns

```ts
{ type: "function", function: { name, description, parameters: schema } }
```

for each entry. `parameters` is the MCP `inputSchema` passed through unchanged — the contract from the brief.

### 2.5 `dispatch`

```ts
async dispatch(namespaced, args) {
  const meta = this.byNamespaced.get(namespaced);
  if (!meta) return { isError: true, content: [{ type: "text", text: `unknown tool: ${namespaced}` }] };
  try {
    return await meta.client.callTool({ name: meta.originalName, arguments: args });
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: `tool error: ${formatError(err)}` }] };
  }
}
```

Errors **never throw out of `dispatch`**. The chat loop relies on this — every dispatch produces a result the model can see, so the model gets a chance to recover or apologise.

### 2.6 `close`

`Promise.allSettled` of `client.close()` for every server. Errors during close are logged once per failing server and otherwise ignored — this only runs at shutdown.

## 3. Chat Loop (`src/chat.ts`)

### 3.1 Context object

```ts
type ChatContext = {
  ollama: Ollama;                  // ollama JS client instance
  model: string;
  options?: Record<string, unknown>;
  pool: McpPool;
  history: Message[];              // mutated in place
  maxToolIterations: number;
  ui: UiHandle;                    // for printing tool traces
};
```

### 3.2 Algorithm — `runTurn(userText, ctx)`

1. **Snapshot** `ctx.history.length` as `rollbackPoint` for use by every error path in this turn.
2. Push `{ role: "user", content: userText }` to `ctx.history`.
3. **Iteration loop** up to `ctx.maxToolIterations`:
   1. Call `ollama.chat({ model, messages: history, tools: pool.getOllamaTools(), options, stream: false })`.
   2. Push `res.message` to history.
   3. If `res.message.tool_calls?.length` is non-empty:
      - For each call:
        - `ui.renderToolCall(call.function.name, call.function.arguments)` — dimmed.
        - **Do not** `JSON.parse(arguments)` — the Ollama JS client returns it already-parsed.
        - `result = await pool.dispatch(call.function.name, call.function.arguments)`.
        - `ui.renderToolResult(result, ctx.ui.toolResultMaxChars)` — dimmed, truncated.
        - Push `{ role: "tool", content: stringifyToolResult(result) }` where `stringifyToolResult` converts `result.content` (the MCP content array) to a single string. If `result.isError`, prefix with `Error: `.
      - Continue the loop (next iteration).
   4. Else (no tool calls in `res.message`): **break out** of the iteration loop and go to step 4.
4. **Final streamed answer** (only reached when step 3 broke out cleanly):
   - Pop the just-pushed final assistant message from `history` (it has no tool calls and we want the model to re-emit it as a stream).
   - Call `ollama.chat({ ..., stream: true })` with the same `messages`, accumulate the streamed `content`, and write each chunk to stdout under the `assistant>` prefix.
   - Push the accumulated assistant message back onto `history`.
   - This costs one extra Ollama round-trip and the streamed reply may differ from the buffered one for non-deterministic settings — both replies are equally valid, and the streaming UX is the user-facing contract from the brief.
5. **Iteration cap hit** (only reached if the iteration loop completed all `maxToolIterations` rounds without ever falling into step 3.4):
   - `ui.printError("max tool iterations reached")`.
   - Splice `history` back to `rollbackPoint`, discarding the user message and every assistant/tool message accumulated this turn.
   - Return — REPL stays alive, user can rephrase or `/clear`.

If `ollama.chat` throws at any point, the same rollback to `rollbackPoint` applies and `printError` reports the error.

### 3.3 `stringifyToolResult`

```ts
function stringifyToolResult(result: ToolResult): string {
  const text = result.content
    .map(part => part.type === "text" ? part.text : JSON.stringify(part))
    .join("\n");
  return result.isError ? `Error: ${text}` : text;
}
```

The model receives the full, untruncated string. Truncation only affects the user-visible trace.

## 4. UI Helpers (`src/ui.ts`)

Pure functions. No state. All output goes to `process.stdout` except errors and warnings, which go to `process.stderr`.

- `printBanner({ model, host, servers })` — model and host on the first two lines, then one line per server: `✓ weather (5 tools)` in green or `✗ github — failed: <reason>` in yellow.
- `renderToolCall(name, args, maxChars)` → writes `chalk.dim("→ " + name + "(" + truncate(JSON.stringify(args), maxChars) + ")")` and a newline.
- `renderToolResult(result, maxChars)` → writes a single dimmed indented line: `chalk.dim("  " + truncate(stringifyToolResult(result), maxChars))`.
- `printPrompt()` → writes `chalk.cyan("you> ")` (no newline). Used directly only if we ever render prompts manually; readline's own prompt is preferred.
- `printAssistantPrefix()` → writes `chalk.green("assistant> ")` once, before streaming starts.
- `printWarning(msg)` → yellow, to stderr.
- `printError(msg)` → red, to stderr.
- `truncate(s, max)` — if `max <= 0`, returns `s` unchanged (disable). Else cuts to `max` and appends `…` if it cut anything.

## 5. REPL & Entry Point (`src/index.ts`)

### 5.1 Argument parsing

Hand-rolled walk of `process.argv.slice(2)`:

- `--config <path>` / `-c <path>` — sets the config path (default `./config.yaml`).
- `--help` / `-h` — prints usage and exits 0.
- Anything else → print usage to stderr and exit 1.

No external CLI parsing dependency.

### 5.2 Startup sequence

1. Parse args.
2. `loadConfig(path)` → typed config object.
3. `McpPool.connect(config.mcp_servers)`.
4. `printBanner(...)`.
5. Initialise `history` with the optional system message: if `config.ollama.system` is set, push `{ role: "system", content: system }`.
6. Construct `Ollama({ host: config.ollama.host })`.
7. Build `ChatContext` and enter the REPL.

### 5.3 REPL loop

```ts
const rl = readline.createInterface({ input, output, prompt: chalk.cyan("you> ") });
rl.prompt();
for await (const line of rl) {
  const input = line.trim();
  if (!input) { rl.prompt(); continue; }
  if (input.startsWith("/")) {
    const handled = await handleSlashCommand(input, ctx);
    if (handled === "exit") break;
  } else {
    await runTurn(input, ctx);
  }
  rl.prompt();
}
await teardown();
```

### 5.4 Slash commands

- `/exit` — return `"exit"` to break the loop. Triggers `teardown`.
- `/clear` — replace `history` with the system-prompt seed (or `[]` if none).
- `/tools` — list tools grouped by server. Empty servers shown as `(no tools)`. If the pool is empty, print `(no servers connected)`.
- `/help` — list the four commands above with one-line descriptions.

Anything else starting with `/` → `printError("unknown command: " + input)`.

### 5.5 Signal handling

- `process.on("SIGINT", () => { teardown().finally(() => process.exit(0)); })`.
- `rl.on("close", ...)` is also wired to `teardown()` in case the user pipes in EOF.
- `teardown()` is idempotent: it sets a `closed` flag and short-circuits on second call.
- `teardown()` does `await pool.close()` then `rl.close()`.

## 6. Error & Failure Matrix

| Failure | Behaviour |
| --- | --- |
| Config file missing / invalid YAML / fails zod | `printError`, exit 1 |
| MCP server fails to connect at startup | `printWarning`, drop server, continue |
| MCP server's `listTools()` throws | Same as connect failure |
| `pool.dispatch` — unknown tool name | Synthetic `isError` result; chat loop sends it to model |
| `pool.dispatch` — `callTool` throws / returns `isError` | Synthetic `isError` result; chat loop sends it to model |
| `ollama.chat` throws | `printError`, splice `history` back to `rollbackPoint`, return to prompt |
| Tool-call iteration cap hit | `printError`, splice `history` back to `rollbackPoint`, return to prompt |
| `SIGINT` mid-turn | Best-effort `teardown`, exit 0 |

## 7. Streaming Decision

The brief asks for streaming on the final user-facing answer only. Two options were considered:

- **Option A (chosen)**: re-issue the final call with `stream: true` after the iteration loop confirms there are no more tool calls. One extra round-trip; the streamed output is the model's actual streaming output.
- **Option B**: chunk the buffered text from the non-streaming call and write it with artificial delays. Zero extra round-trips, but the "streaming" feel is fake and the timing is unrelated to the model.

Option A wins on correctness and user experience. Token cost is acceptable for an interactive REPL.

## 8. Iteration Cap & Error Rollback

Both `max_tool_iterations` exceeded and any `ollama.chat` exception splice `history` back to `rollbackPoint` (the length captured at turn entry, before the user message was pushed). Rationale: the user's REPL is still alive, but a half-finished turn full of orphan tool calls in history would confuse the next turn. Symmetric handling for both error paths gives the user a clean retry.

## 9. Testing Strategy

### 9.1 Framework

`vitest`, native ESM, no transpile. `npm test` runs the suite.

### 9.2 `test/helpers/fake-mcp-server.ts`

Spins up a real MCP `Server` from `@modelcontextprotocol/sdk` over a Streamable HTTP transport bound to `127.0.0.1:0`. Exposes:

```ts
type FakeMcpServer = {
  url: string;                  // includes the random port
  registerTool(name: string, schema: unknown, impl: (args) => ToolResult): void;
  close(): Promise<void>;
};
```

Each test gets its own fresh server. This is a real MCP roundtrip, not a mock — much higher confidence than a stub.

### 9.3 `test/helpers/fake-ollama.ts`

A typed object matching the subset of the `ollama` client we use: `chat({ stream: false })` returns canned `Message`s from a queue; `chat({ stream: true })` returns an async iterator yielding canned chunks. Tests push expected responses into the queue before triggering the chat loop.

### 9.4 Cases

**`config.test.ts`**
- Happy path: full file parses, defaults applied where unset.
- Missing file → readable error.
- Malformed YAML → readable error mentioning line/column.
- Missing required field (`ollama.model`) → readable error.
- `mcp_servers` empty → readable error.
- Invalid server name (contains `__`) → readable error.
- `ui.tool_result_max_chars: 0` → accepted; `truncate` becomes a no-op.

**`mcp-pool.test.ts`** (uses `fake-mcp-server`)
- Connect to one server, `getOllamaTools()` returns namespaced entries with passthrough schemas.
- Dispatch routes to the correct server based on namespace prefix.
- Dispatch to unknown namespaced name → `isError` result, no throw.
- Dispatch where the tool implementation throws → `isError` result, no throw.
- Two servers, identical tool names — both reachable via their namespace.
- Connect with one healthy server and one URL pointing nowhere → pool contains only the healthy one, warning was emitted.
- `close()` closes all clients; second call is a no-op.

**`chat.test.ts`** (uses both fakes)
- Zero-tool turn: user message → assistant final → history contains both, streamed text matches.
- One tool call: user → assistant(tool_calls) → tool result → assistant final. History sequence and order asserted.
- Multi-server tool dispatch in one turn: model emits two tool_calls in one assistant message, both dispatched, both results appended in order.
- Iteration cap: configure `maxToolIterations: 2`, model loops forever — error printed, history rolled back to pre-turn snapshot.
- Tool error: dispatch returns `isError` → tool message has `Error: ` prefix → model gets a chance to recover with a final answer.
- Streaming on final: stream chunks are concatenated and become the final assistant message in history.
- `JSON.parse` is **not** called on `tool_calls[].function.arguments` — verified by passing an object value and asserting it reaches the dispatch unchanged.

No tests for `index.ts` — its REPL plumbing is covered by the manual acceptance test (§11).

## 10. `package.json` shape

```jsonc
{
  "name": "skadi",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "start": "tsx src/index.ts",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "...",
    "chalk": "...",
    "ollama": "...",
    "yaml": "...",
    "zod": "..."
  },
  "devDependencies": {
    "@types/node": "...",
    "tsx": "...",
    "typescript": "...",
    "vitest": "..."
  }
}
```

Versions are pinned at install time; specific minors are not part of the design.

## 11. Acceptance Test (from the brief, unchanged)

With a config pointing to at least one working HTTP MCP server:

1. Run `npm start`, see the banner with model, host, connected servers, and tool counts.
2. `/tools` → all tools listed, grouped by server.
3. Ask "what tools do you have?" — model answers in natural language.
4. Ask a question that requires a tool (e.g. weather lookup) and observe:
   - The dimmed `→ server__tool({...})` and the dimmed truncated result.
   - The streamed final answer.
5. `/clear` → history is reset (system prompt re-seeded if configured).
6. `Ctrl+C` or `/exit` → process exits cleanly without unhandled errors or stranded sockets.

## 12. Open Items

None — pending implementation plan from `writing-plans`.

## 13. Implementation Notes (from the brief, retained)

- The MCP SDK is ESM-only — use ESM imports with `.js` extensions in source (`from "./config.js"`), even though sources are `.ts`. Run with `tsx`.
- Ollama returns `tool_calls[].function.arguments` as an **already-parsed object**, not a JSON string. Do not `JSON.parse` it again.
- Do **not** stream during tool-call resolution iterations — the loop needs the complete message to know whether tool calls are present. Stream only on the final user-facing turn.
- Tool list shape for Ollama: `{ type: "function", function: { name, description, parameters } }` where `parameters` is the MCP `inputSchema` passed through unchanged.
- Tool result message shape: `{ role: "tool", content: "<stringified result>" }`. The MCP `result.content` array is converted to a single string per §3.3.
- Single `Map<namespacedName, ToolMeta>` for dispatch — one lookup per call.
- Failed MCP connections are warnings, not fatal. Failed tool calls are tool results with an error string — let the model decide.

## 14. Post-implementation deviations (current behaviour)

The sections above describe the design at the time of approval. The shipped code intentionally diverges in a few places — captured here so the spec stays a useful map of the codebase rather than a stale wishlist.

- **Final-answer streaming (§3.2 step 4, §7).** The shipped code does **not** re-issue the final call with `stream: true`. The buffered final assistant message (already received in the loop's last non-streaming iteration) is printed directly. Reason: with `tools:` enabled in the re-issue, non-deterministic small models (gemma4 etc.) routinely re-decide to call tools on the second pass, producing an empty-content stream and a blank assistant turn. The buffered text is what the model committed to. Saves a round-trip too. Commit `ab74db0`.
- **Reasoning-model fallback (extension to §3.2).** When the buffered final message has empty `content` but a non-empty `thinking` field (some Ollama reasoning models), `runTurn` prints `thinking` instead. If both are empty, it prints `(no response)`. Commit `9532512`.
- **REPL prompt characters (§4 / §5.3).** The input prompt is `❯ ` (green) instead of `you> `; the assistant prefix is `❚ ` (red) instead of `assistant> `. Blank lines separate user input, each tool-call group, and the assistant answer. Commits `5894d87`, `550a966`, `15cb265`, `c7363bb`, `b034c68`.
- **Auth shorthand (extends §1).** `mcp_servers[].auth` accepts a discriminated union of `{ type: "bearer", token }`, `{ type: "api_key", header, value }`, or `{ type: "basic", username, password }`. `resolveServerHeaders(cfg)` in `src/mcp-pool.ts` translates `auth` to a header entry; raw `headers` still works and wins on key collision. OAuth 2.1 / PKCE is intentionally deferred. Commit `cbde959`.
- **Bundled fake-weather server.** `scripts/fake-weather-server.ts` (started via `npm run fake-weather`) is a standalone in-process MCP server with `get_weather` / `get_forecast` / `list_cities`, gated behind `x-api-key: dev-key-123` (overridable via `WEATHER_API_KEY`). Lets the manual acceptance test in §11 run with no external dependencies. Commits `1160d18`, `f811260`.
- **`McpPool` hardening.** `getServers()` returns a defensive shallow copy; `close()` also clears the `servers` array. `index.ts` wraps banner + `runRepl` in `try/finally` that closes the pool on throws. Commits `2023ad4`, `90074e1`.
- **`chat.ts` import order.** Imports were initially mid-file; hoisted to the top. Commit `b60872c`.

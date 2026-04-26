# One-shot `--prompt` mode

Date: 2026-04-26
Status: Approved (design)

## Problem

Today, skadi is interactive only: `npm start` opens a REPL. There is no way to ask the model a single question from a script, a shell pipeline, or another process and get just the answer back.

We want a non-interactive one-shot mode:

```bash
npm start -- --prompt "What is the weather in Berlin?"
```

…where stdout is exactly the model's final answer, suitable for piping.

## Goals

- Send one prompt, print one answer, exit.
- Stdout is *only* the final answer text + trailing newline. No banner, no tool traces, no ANSI color.
- Tool calls still execute under the hood; they just don't print anything.
- Errors go to stderr; process exits non-zero.

## Non-goals

- Streaming output. The answer is printed once, when complete.
- Reading the prompt from stdin or a file. Only `--prompt <text>` for now.
- Configurable verbosity flags (e.g. `--verbose`, `--show-tools`). YAGNI — silent is the only one-shot mode.
- Multi-turn / conversational one-shot. A single user turn, then exit.
- Reusing the existing REPL banner or slash-command machinery in this mode.

## CLI surface

`parseArgs` gains a third variant of `ParsedArgs`:

```ts
| { kind: "oneshot"; configPath: string; prompt: string }
```

Flags:

- `--prompt <text>` or `-p <text>` — sets `kind: "oneshot"`.
- `--config <path>` / `-c <path>` — already exists; works alongside `--prompt`.
- `--help` / `-h` — already wins over everything; unchanged.

Rules:

- Missing or empty value (`--prompt` with nothing after, or `--prompt ""`) → `{ kind: "error", message: "--prompt requires non-empty text" }`. Both cases use the same error message; the existing `if (!v)` pattern in `parseArgs` already collapses them.
- Order-independent with `--config`.
- `--help` text in `formatHelp()` updated to document `-p, --prompt`.

## Execution path

`main()` switches on `parsed.kind`:

| kind        | behavior                                                                   |
| ----------- | -------------------------------------------------------------------------- |
| `"help"`    | unchanged: print help, exit 0                                              |
| `"error"`   | unchanged: print error + help to stderr, exit 1                            |
| `"run"`     | unchanged: load config, connect pool, print banner, `runRepl(...)`         |
| `"oneshot"` | load config, connect pool **silently**, run one silent turn, print answer, exit |

In `"oneshot"` mode:

1. Load config. Failure → stderr + exit 1 (existing helper).
2. `McpPool.connect(config.mcp_servers)`. **Do not** call `ui.printBanner` and **do not** print per-server status, even on failure. Failed servers just mean their tools are absent from `pool.getOllamaTools()` — the model proceeds with whatever is available.
3. Build the same initial history the REPL would: `[{ role: "system", content: config.ollama.system }]` if a system prompt is configured, else `[]`.
4. Call `runTurn(prompt, ctx, { silent: true })` (see next section). It returns the final answer string, or throws on error.
5. Write `answer + "\n"` to `process.stdout` with no `chalk` wrapping.
6. `await pool.close()` in a `finally` block (mirrors current `main`).
7. Return exit code 0 on success, 1 on any thrown error.

Errors during the chat (Ollama unreachable, max tool iterations, etc.) → write the message to stderr via `ui.printError` (which already targets stderr) and return exit code 1.

## Silencing `runTurn`

`runTurn` currently calls these UI functions:

- `ui.renderToolCall(name, args, max)`
- `ui.renderToolResult(text, max)`
- `ui.printBlankLine()` (between tool batches)
- `ui.printAssistantPrefix()`, `ui.printAssistantChunk(visible)`, `ui.printAssistantEnd()`
- `ui.printError(...)` (on max-iterations and on caught chat errors)

Approach: **add a `silent: boolean` option** to `runTurn`. Each `ui.*` call **inside `runTurn`** is gated on `!silent`. Function returns the visible answer string (or throws) so the caller can do its own output. Note: `main()`'s oneshot branch may still call `ui.printError` for chat failures — that helper writes to stderr (with chalk that auto-strips when piped), so it does not pollute stdout.

Signature change:

```ts
export async function runTurn(
  userText: string,
  ctx: ChatContext,
  opts?: { silent?: boolean },
): Promise<string | null>;
```

Semantics:

- Non-silent (REPL caller): unchanged behavior. Returns the final visible string for completeness, but the REPL ignores the return value. On "max tool iterations" or caught error, prints via `ui.printError` and returns `null` (matches current "swallow and continue" REPL behavior).
- Silent (oneshot caller): no `ui.*` calls happen at all. On success, returns the visible string. On "max tool iterations" or caught chat error, **throws** an `Error` with a clear message — the oneshot caller in `main` catches it, writes to stderr, and exits 1.

Why option A over a renderer-injection refactor: only one second consumer (oneshot mode) needs different output, and what it needs is *no* output. Adding an interface and two implementations now would be premature. If a third mode appears (e.g. JSON output, web UI), revisit.

History handling stays as-is in silent mode — we still push user/assistant/tool messages into the local `history` array so the tool-call loop works correctly. The array is just discarded after the turn ends; oneshot doesn't persist conversation.

## Output and exit codes

| Situation                          | Stdout                  | Stderr                         | Exit |
| ---------------------------------- | ----------------------- | ------------------------------ | ---- |
| Successful one-shot answer         | `answer + "\n"`         | empty                          | 0    |
| Empty prompt / arg parse error     | empty                   | error + help                   | 1    |
| Config load error                  | empty                   | config error                   | 1    |
| Chat error (Ollama down, etc.)     | empty                   | error message                  | 1    |
| Max tool iterations reached        | empty                   | `"max tool iterations reached"` | 1   |
| MCP server connect failure (some)  | `answer + "\n"`         | empty (silent — tools missing) | 0    |
| MCP server connect failure (all)   | `answer + "\n"` if model can answer without tools; otherwise the chat error path | possibly empty | 0 or 1 |

No ANSI escape codes appear in stdout regardless of TTY detection.

## Architecture (delta from today)

```
src/
├── index.ts          # parseArgs gains "oneshot"; main() handles new branch
├── index-repl.ts     # unchanged
├── chat.ts           # runTurn gains opts.silent; returns string|null; throws in silent error path
├── mcp-pool.ts       # unchanged
├── ui.ts             # unchanged (silencing happens at the call sites in chat.ts)
└── config.ts         # unchanged
```

## Tests

Following the existing pattern (real in-process MCP server + stubbed `Ollama`):

1. `parseArgs`:
   - `--prompt "hello"` → `{ kind: "oneshot", configPath: "./config.yaml", prompt: "hello" }`
   - `-p "hi" --config foo.yaml` → `{ kind: "oneshot", configPath: "foo.yaml", prompt: "hi" }`
   - `--prompt ""` → `{ kind: "error", ... }`
   - `--prompt` with no following arg → `{ kind: "error", ... }`
   - `--help` still wins over `--prompt`

2. `runTurn` silent mode:
   - Stubbed Ollama returns a final assistant message → `runTurn(..., { silent: true })` resolves to the answer string; no `ui.*` side effects observable.
   - Stubbed Ollama emits one tool call, then a final answer → tool dispatches against the in-process MCP server; final answer returned; no UI output.
   - Stubbed Ollama keeps emitting tool calls past `max_tool_iterations` → throws an `Error("max tool iterations reached")`.
   - Stubbed Ollama throws → `runTurn` rethrows in silent mode (instead of swallowing).

3. End-to-end `main()` oneshot path:
   - Capture `process.stdout.write` and `process.stderr.write`. Run `main(["--prompt", "hi"])` against a temp config pointing at a real in-process MCP server, with stubbed Ollama returning `"hello there"`. Assert stdout = `"hello there\n"`, stderr = `""`, return value = 0.
   - Same setup, Ollama stubbed to throw → stdout empty, stderr non-empty, return value 1.

4. Regression:
   - Existing REPL tests still pass — `runTurn` default behavior (no opts) unchanged.

## Open questions

None at design time. Implementation may surface minor decisions (exact error message strings, whether to expose the answer string from REPL `runTurn` for future use) — handle those in the plan.

# One-shot `--prompt` Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a non-interactive one-shot mode to skadi: `npm start -- --prompt "..."` runs a single chat turn, prints only the final answer to stdout, and exits — suitable for shell pipelines.

**Architecture:** Extend `parseArgs` with a third `oneshot` variant. Add a `silent` option to `runTurn` that suppresses all `ui.*` calls inside the function and returns the final answer string (throwing on chat errors). Add an `oneshot` branch in `main()` that connects the MCP pool silently, runs one turn, writes `answer + "\n"` to stdout, and exits with code 0/1.

**Tech Stack:** TypeScript, Node.js, vitest, ollama JS client, @modelcontextprotocol/sdk.

**Spec:** `docs/superpowers/specs/2026-04-26-oneshot-prompt-mode-design.md`

---

## File Structure

| File | Action | Responsibility |
| ---- | ------ | -------------- |
| `src/index.ts` | Modify | Add `oneshot` variant to `ParsedArgs`; teach `parseArgs` `--prompt`/`-p`; add `oneshot` branch to `main()`; update `formatHelp()`; expose injectable `createOllama` for tests |
| `src/chat.ts` | Modify | Add `opts?: { silent?: boolean }` to `runTurn`; gate every `ui.*` call inside the function on `!silent`; return final answer string; throw on chat error in silent mode |
| `src/index-repl.ts` | Modify (1 line) | Optionally swallow new return value of `runTurn` (no behavioral change) |
| `test/index-args.test.ts` | Modify | Add tests for `--prompt`/`-p` parsing and the updated help text |
| `test/chat.test.ts` | Modify | Add `runTurn(... { silent: true })` tests for success + error paths; verify default (non-silent) behavior unchanged |
| `test/index-main.test.ts` | Create | End-to-end tests for the new `oneshot` branch in `main()` (stdout/stderr/exit-code assertions) |

---

## Task 1: `parseArgs` accepts `--prompt` / `-p`

**Files:**
- Modify: `src/index.ts` (add `oneshot` variant; extend `parseArgs`)
- Test: `test/index-args.test.ts`

- [ ] **Step 1: Write the failing tests**

Append the following to `test/index-args.test.ts` inside the existing `describe("parseArgs", ...)` block:

```ts
  it("accepts --prompt <text>", () => {
    expect(parseArgs(["--prompt", "hello"])).toEqual({
      kind: "oneshot",
      configPath: "./config.yaml",
      prompt: "hello",
    });
  });

  it("accepts -p <text>", () => {
    expect(parseArgs(["-p", "hi"])).toEqual({
      kind: "oneshot",
      configPath: "./config.yaml",
      prompt: "hi",
    });
  });

  it("combines --prompt with --config in either order", () => {
    expect(parseArgs(["-p", "hi", "--config", "foo.yaml"])).toEqual({
      kind: "oneshot",
      configPath: "foo.yaml",
      prompt: "hi",
    });
    expect(parseArgs(["--config", "bar.yaml", "--prompt", "hi"])).toEqual({
      kind: "oneshot",
      configPath: "bar.yaml",
      prompt: "hi",
    });
  });

  it("rejects --prompt with no value", () => {
    const r = parseArgs(["--prompt"]);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.message).toMatch(/--prompt requires non-empty text/);
  });

  it("rejects --prompt with empty string", () => {
    const r = parseArgs(["--prompt", ""]);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.message).toMatch(/--prompt requires non-empty text/);
  });

  it("--help still wins over --prompt", () => {
    expect(parseArgs(["--prompt", "hi", "--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["--help", "--prompt", "hi"])).toEqual({ kind: "help" });
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run test/index-args.test.ts`
Expected: New tests fail (some compile errors from `kind: "oneshot"` not being in `ParsedArgs` union; runtime `parseArgs` doesn't handle `--prompt`).

- [ ] **Step 3: Extend `ParsedArgs` and implement parsing**

In `src/index.ts`, replace the `ParsedArgs` type and `parseArgs` function:

```ts
export type ParsedArgs =
  | { kind: "run"; configPath: string }
  | { kind: "oneshot"; configPath: string; prompt: string }
  | { kind: "help" }
  | { kind: "error"; message: string };

export function parseArgs(argv: string[]): ParsedArgs {
  let configPath = "./config.yaml";
  let prompt: string | null = null;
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
    if (a === "--prompt" || a === "-p") {
      const v = argv[i + 1];
      if (!v) return { kind: "error", message: "--prompt requires non-empty text" };
      prompt = v;
      i++;
      continue;
    }
    return { kind: "error", message: `unknown argument: ${a}` };
  }
  if (prompt !== null) return { kind: "oneshot", configPath, prompt };
  return { kind: "run", configPath };
}
```

Note: the existing `if (!v)` check naturally rejects both missing-value (`undefined`) and empty-string (`""`) for `--prompt`, satisfying both tests with one branch.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run test/index-args.test.ts`
Expected: All `parseArgs` tests pass (old + new).

- [ ] **Step 5: Run full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: All tests pass; tsc reports no errors.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts test/index-args.test.ts
git commit -m "feat(args): add --prompt/-p flag parsing for one-shot mode"
```

---

## Task 2: `formatHelp` documents `--prompt`

**Files:**
- Modify: `src/index.ts` (`formatHelp`)
- Test: `test/index-args.test.ts`

- [ ] **Step 1: Write the failing test**

Append to the existing `describe("formatHelp", ...)` block in `test/index-args.test.ts`:

```ts
  it("mentions --prompt and -p", () => {
    const help = formatHelp();
    expect(help).toMatch(/--prompt/);
    expect(help).toMatch(/-p/);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run test/index-args.test.ts -t "mentions --prompt"`
Expected: FAIL — current help text doesn't mention `--prompt`.

- [ ] **Step 3: Update `formatHelp`**

In `src/index.ts`, replace the `formatHelp` function:

```ts
export function formatHelp(): string {
  return [
    "skadi — console MCP chat client",
    "",
    "Usage:",
    "  npm start                              # uses ./config.yaml",
    "  npm start -- --config foo.yaml         # custom config path",
    '  npm start -- --prompt "your question"  # one-shot mode (prints answer to stdout)',
    "",
    "Options:",
    "  -c, --config <path>    path to YAML config (default ./config.yaml)",
    "  -p, --prompt <text>    one-shot mode: send a single prompt and exit",
    "  -h, --help             show this help",
    "",
    "Slash commands inside the REPL:",
    "  /exit    quit",
    "  /clear   reset history (re-seeds system prompt if configured)",
    "  /tools   list tools grouped by server",
    "  /help    show this command list",
    "",
  ].join("\n");
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run test/index-args.test.ts`
Expected: All pass.

- [ ] **Step 5: Commit**

```bash
git add src/index.ts test/index-args.test.ts
git commit -m "docs(help): document --prompt flag in formatHelp"
```

---

## Task 3: `runTurn` gains a `silent` option

**Files:**
- Modify: `src/chat.ts` (`runTurn` signature + UI gating + error semantics)
- Modify: `src/index-repl.ts` (one-line: existing `await runTurn(...)` keeps working — no change needed unless TS complains)
- Test: `test/chat.test.ts` (new `describe` block for silent mode)

The non-silent default behavior must remain identical: existing tests in `test/chat.test.ts` (which spy on stdout/stderr and assert history rollback on iteration cap) must keep passing without modification.

- [ ] **Step 1: Write the failing tests**

Append to `test/chat.test.ts`:

```ts
describe("runTurn — silent mode", () => {
  it("returns the final answer string and writes nothing to stdout", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "hello there" });

    pool = await emptyPool();
    const history: Message[] = [];
    const result = await runTurn("hi", ctxFor(ollama, pool, history), { silent: true });

    expect(result).toBe("hello there");
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(stderrSpy).not.toHaveBeenCalled();
    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("dispatches tool calls silently and returns the final answer", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    pool = await poolWith((s) =>
      s.registerTool(
        {
          name: "get_weather",
          description: "weather",
          inputSchema: { type: "object", properties: { city: { type: "string" } } },
        },
        async (args) => ({ content: [{ type: "text", text: `sunny in ${args.city}` }] }),
      ),
    );

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [
        { function: { name: "srv0__get_weather", arguments: { city: "Berlin" } } },
      ],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "It's sunny in Berlin." });

    const result = await runTurn(
      "weather in Berlin?",
      ctxFor(ollama, pool, []),
      { silent: true },
    );

    expect(result).toBe("It's sunny in Berlin.");
    expect(stdoutSpy).not.toHaveBeenCalled();
    stdoutSpy.mockRestore();
  });

  it("falls back to thinking field when content is empty", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const ollama = new FakeOllama();
    // FakeMessage doesn't model `thinking` directly; cast through unknown.
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      thinking: "the answer is 42",
    } as unknown as Parameters<typeof ollama.enqueueNonStream>[0]);

    pool = await emptyPool();
    const result = await runTurn("?", ctxFor(ollama, pool, []), { silent: true });

    expect(result).toBe("the answer is 42");
    stdoutSpy.mockRestore();
  });

  it("throws on max tool iterations in silent mode", async () => {
    pool = await poolWith((s) =>
      s.registerTool(
        { name: "loop", description: "", inputSchema: { type: "object" } },
        async () => ({ content: [{ type: "text", text: "again" }] }),
      ),
    );

    const ollama = new FakeOllama();
    for (let i = 0; i < 3; i++) {
      ollama.enqueueNonStream({
        role: "assistant",
        content: "",
        tool_calls: [{ function: { name: "srv0__loop", arguments: {} } }],
      });
    }

    const history: Message[] = [];
    await expect(
      runTurn(
        "loop",
        { ...ctxFor(ollama, pool, history), maxToolIterations: 2 },
        { silent: true },
      ),
    ).rejects.toThrow(/max tool iterations/);
    expect(history).toEqual([]); // rolled back
  });

  it("rethrows underlying chat errors in silent mode", async () => {
    pool = await emptyPool();
    const broken: Pick<FakeOllama, "chat"> = {
      chat: () => {
        throw new Error("ollama down");
      },
    };
    const history: Message[] = [];
    await expect(
      runTurn("x", ctxFor(broken as unknown as FakeOllama, pool, history), { silent: true }),
    ).rejects.toThrow(/ollama down/);
    expect(history).toEqual([]); // rolled back
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run test/chat.test.ts -t "silent mode"`
Expected: FAIL — `runTurn` doesn't accept a third argument; types don't match; behavior wrong.

- [ ] **Step 3: Update `runTurn` signature and implementation**

Replace the entire body of `runTurn` in `src/chat.ts` with:

```ts
export async function runTurn(
  userText: string,
  ctx: ChatContext,
  opts?: { silent?: boolean },
): Promise<string | null> {
  const silent = opts?.silent === true;
  const rollbackPoint = ctx.history.length;
  ctx.history.push({ role: "user", content: userText });

  type FinalAssistant = {
    role: "assistant";
    content: string;
    thinking?: string;
    tool_calls?: AssistantToolCall[];
  };
  let final: FinalAssistant | null = null;

  try {
    for (let i = 0; i < ctx.maxToolIterations; i++) {
      const tools: OllamaTool[] = ctx.pool.getOllamaTools();
      const res = (await ctx.ollama.chat({
        model: ctx.model,
        messages: ctx.history as unknown as Message[],
        tools: tools.length ? (tools as unknown as Parameters<typeof ctx.ollama.chat>[0]["tools"]) : undefined,
        options: ctx.options,
        stream: false,
      })) as { message: FinalAssistant };

      const msg = res.message;
      ctx.history.push({ role: "assistant", content: msg.content, tool_calls: msg.tool_calls });

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          const args = call.function.arguments;
          if (!silent) ui.renderToolCall(call.function.name, args, ctx.toolResultMaxChars);
          const result = await ctx.pool.dispatch(call.function.name, args);
          const text = stringifyToolResult(result);
          if (!silent) ui.renderToolResult(text, ctx.toolResultMaxChars);
          ctx.history.push({ role: "tool", content: text });
        }
        if (!silent) ui.printBlankLine();
        continue;
      }

      final = msg;
      ctx.history.pop();
      break;
    }

    if (!final) {
      ctx.history.length = rollbackPoint;
      if (silent) throw new Error("max tool iterations reached");
      ui.printError("max tool iterations reached");
      return null;
    }

    const visible = final.content?.trim()
      ? final.content
      : final.thinking?.trim()
        ? final.thinking
        : "(no response)";

    if (!silent) {
      ui.printAssistantPrefix();
      ui.printAssistantChunk(visible);
      ui.printAssistantEnd();
    }

    ctx.history.push({ role: "assistant", content: visible });
    return visible;
  } catch (err) {
    ctx.history.length = rollbackPoint;
    if (silent) throw err;
    ui.printError((err as Error).message ?? String(err));
    return null;
  }
}
```

Key changes from the prior version:
1. New `opts?: { silent?: boolean }` parameter; local `silent` flag.
2. Every `ui.*` call gated on `!silent`.
3. Return type now `Promise<string | null>` (was `Promise<void>`); on success returns `visible`.
4. Max-iterations branch: in silent mode throws; otherwise prints error and returns `null` (matches prior REPL behavior of swallowing the error).
5. Catch block: in silent mode rethrows; otherwise prints error and returns `null`.
6. History rollback now happens on max-iterations too (previously only the catch path rolled back; the iteration-cap path also rolled back via the `ctx.history.length = rollbackPoint` line — kept).

- [ ] **Step 4: Run all chat tests**

Run: `npx vitest run test/chat.test.ts`
Expected: All tests pass — both the new silent-mode block and all pre-existing tests (which call `runTurn(text, ctx)` with no opts and rely on stdout side effects + history rollback).

- [ ] **Step 5: Run full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: All tests pass; tsc reports no errors.

If `index-repl.ts` has a TS error because `runTurn` now returns `Promise<string | null>` instead of `Promise<void>`, the existing `await runTurn(line, {...})` call still type-checks (the promise resolves to a value, which is unused). No change needed there.

- [ ] **Step 6: Commit**

```bash
git add src/chat.ts test/chat.test.ts
git commit -m "feat(chat): add silent option to runTurn for non-interactive callers"
```

---

## Task 4: `main()` handles the `oneshot` branch (with injectable Ollama factory)

**Files:**
- Modify: `src/index.ts` (`main` signature + `oneshot` branch + injectable factory)
- Create: `test/index-main.test.ts`

`main()` currently constructs `new Ollama({ host })` directly, which makes end-to-end tests need a real Ollama server. To test the oneshot path, we expose a tiny seam: an optional `createOllama` dep injected via a second argument. This mirrors what `chat.test.ts` already does at the `ChatContext` level (passing `FakeOllama` cast as `Ollama`).

- [ ] **Step 1: Write the failing tests**

Create `test/index-main.test.ts`:

```ts
import { describe, it, expect, afterEach, vi } from "vitest";
import type { Ollama } from "ollama";
import { main } from "../src/index.js";
import { startFakeMcpServer, type FakeMcpServer } from "./helpers/fake-mcp-server.js";
import { FakeOllama } from "./helpers/fake-ollama.js";
import { withTempConfig } from "./helpers/tmp.js";

const servers: FakeMcpServer[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (cleanups.length) cleanups.pop()!();
});

async function configWithFakeServer(): Promise<{ path: string; serverUrl: string }> {
  const s = await startFakeMcpServer("e2e");
  s.registerTool(
    {
      name: "get_weather",
      description: "weather",
      inputSchema: { type: "object", properties: { city: { type: "string" } } },
    },
    async (args) => ({ content: [{ type: "text", text: `sunny in ${args.city}` }] }),
  );
  servers.push(s);
  const cfg = withTempConfig(
    [
      "ollama:",
      "  host: http://127.0.0.1:11434",
      "  model: test-model",
      "mcp_servers:",
      "  - name: e2e",
      `    url: ${s.url}`,
      "",
    ].join("\n"),
  );
  cleanups.push(cfg.cleanup);
  return { path: cfg.path, serverUrl: s.url };
}

describe("main() — oneshot mode", () => {
  it("writes only the final answer to stdout and exits 0", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "hello there" });

    const code = await main(["--config", path, "--prompt", "hi"], {
      createOllama: () => ollama as unknown as Ollama,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("hello there\n");
    expect(stderrChunks.join("")).toBe("");

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("executes tool calls silently and prints only the final answer", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "e2e__get_weather", arguments: { city: "Berlin" } } }],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "It's sunny in Berlin." });

    const code = await main(["--config", path, "--prompt", "weather"], {
      createOllama: () => ollama as unknown as Ollama,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("It's sunny in Berlin.\n");

    stdoutSpy.mockRestore();
  });

  it("exits 1 with stderr message when the chat fails", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const broken = {
      chat: () => {
        throw new Error("ollama down");
      },
    };

    const code = await main(["--config", path, "--prompt", "hi"], {
      createOllama: () => broken as unknown as Ollama,
    });

    expect(code).toBe(1);
    expect(stdoutChunks.join("")).toBe("");
    expect(stderrChunks.join("")).toMatch(/ollama down/);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("exits 1 with empty prompt before connecting any pool", async () => {
    const stderrChunks: string[] = [];
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const code = await main(["--prompt", ""]);
    expect(code).toBe(1);
    expect(stderrChunks.join("")).toMatch(/--prompt requires non-empty text/);

    stderrSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run test/index-main.test.ts`
Expected: FAIL — `main` doesn't accept a second `deps` arg; no `oneshot` branch exists.

- [ ] **Step 3: Add `MainDeps` and the `oneshot` branch in `main()`**

In `src/index.ts`, replace `import { Ollama } from "ollama";` with the same import (no change), then update `main()` and add the deps type. Replace the entire `main` function and its callsite at the bottom of the file:

```ts
export type MainDeps = {
  createOllama?: (host: string) => Ollama;
};

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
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

  const makeOllama = deps.createOllama ?? ((host: string) => new Ollama({ host }));

  if (parsed.kind === "oneshot") {
    const pool = await McpPool.connect(config.mcp_servers);
    try {
      const ollama = makeOllama(config.ollama.host);
      const history = config.ollama.system
        ? [{ role: "system" as const, content: config.ollama.system }]
        : [];
      const { runTurn } = await import("./chat.js");
      try {
        const answer = await runTurn(
          parsed.prompt,
          {
            ollama,
            model: config.ollama.model,
            options: config.ollama.options,
            pool,
            history,
            maxToolIterations: config.ollama.max_tool_iterations,
            toolResultMaxChars: config.ui.tool_result_max_chars,
          },
          { silent: true },
        );
        if (answer === null) return 1;
        process.stdout.write(answer + "\n");
        return 0;
      } catch (err) {
        ui.printError((err as Error).message ?? String(err));
        return 1;
      }
    } finally {
      await pool.close();
    }
  }

  // parsed.kind === "run"
  const pool = await McpPool.connect(config.mcp_servers);
  try {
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

    const ollama = makeOllama(config.ollama.host);
    await runRepl({ config, pool, ollama });
  } finally {
    await pool.close();
  }
  return 0;
}
```

Notes:
- `await import("./chat.js")` is used to avoid adding a top-of-file `runTurn` import only used in oneshot mode. If you prefer, hoist it to a top-level static import — both work. The dynamic import keeps the REPL startup path unchanged.
- The `oneshot` branch never calls `ui.printBanner` and never prints per-server status, satisfying the spec's "fully silent on startup" rule.
- `ui.printError` is allowed in the oneshot branch because it writes to stderr (chalk auto-strips colors when stderr is piped).

- [ ] **Step 4: Run main tests**

Run: `npx vitest run test/index-main.test.ts`
Expected: All four tests pass.

- [ ] **Step 5: Run full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: Everything passes.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts test/index-main.test.ts
git commit -m "feat(cli): add one-shot --prompt mode to main()"
```

---

## Task 5: README documentation

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a "One-shot mode" subsection under "Run"**

In `README.md`, locate the `## Run` section and append the following before `## Slash commands`:

```markdown
### One-shot mode

For scripts and pipelines, pass `--prompt` to send a single question and exit. Stdout receives only the model's final answer (no banner, no tool traces, no ANSI color):

```bash
npm start -- --prompt "What is the weather in Berlin?"
# → It's sunny in Berlin.
```

Tool calls still execute under the hood; you just don't see them. Errors go to stderr; the process exits with code `1` on failure.
```

(Use a fenced block-within-a-block by indenting the inner ```bash to match — adjust as needed for the existing README's markdown style.)

- [ ] **Step 2: Verify the file renders sensibly**

Run: `head -120 README.md`
Expected: New "One-shot mode" subsection appears between the existing `npm start` invocation and `## Slash commands`.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs(readme): document --prompt one-shot mode"
```

---

## Task 6: Manual smoke test

**Files:** none (verification only)

- [ ] **Step 1: Start the bundled fake weather server**

In one terminal: `npm run fake-weather`

- [ ] **Step 2: Run a one-shot prompt against it**

In another terminal:

```bash
npm start -- --prompt "what tools do you have available?"
```

(Requires a running Ollama at `http://localhost:11434` with the configured model.)

Expected:
- Stdout: a single answer ending with a newline. Nothing else.
- No banner, no `→ srv__tool(...)` lines, no `❚` prefix.
- Exit code `0` (`echo $?`).

- [ ] **Step 3: Test stderr/exit on error**

```bash
npm start -- --prompt "hi" --config /nonexistent/config.yaml
echo $?
```

Expected: error message on stderr, exit code `1`, stdout empty.

- [ ] **Step 4: Test pipe behavior**

```bash
npm start -- --prompt "say only the word: hello" | wc -l
```

Expected: `1` (one line = the answer + newline).

- [ ] **Step 5: Confirm REPL still works**

```bash
npm start
```

Expected: banner appears, REPL prompt `❯` shows up; `/help` works; `/exit` quits cleanly.

(No commit — this task is verification only.)

---

## Self-Review

**Spec coverage check:**

| Spec section | Implemented in |
| ------------ | -------------- |
| `--prompt`/`-p` flag, `oneshot` ParsedArgs variant | Task 1 |
| Help text mentions `--prompt` | Task 2 |
| `runTurn` silent option, gates `ui.*`, returns string, throws on error | Task 3 |
| `main()` oneshot branch, no banner, no per-server lines | Task 4 |
| Stdout = answer + `\n`, no ANSI color | Task 4 (passes plain `visible` to `process.stdout.write`) |
| Stderr on error via `ui.printError` | Task 4 |
| Exit codes 0/1 | Task 4 |
| Empty / missing prompt error message | Task 1 (parsing) + Task 4 (test asserts main returns 1) |
| MCP server failure tolerated silently | Task 4 (no banner, pool connects with whatever works — already existing pool behavior) |
| Tests: parseArgs, runTurn silent, end-to-end main, regression | Tasks 1, 3, 4 |
| README mention | Task 5 |

No gaps.

**Placeholder scan:** No "TBD", "TODO", or "implement later" wording. Every code step shows the actual code. Every test step shows actual assertions. ✓

**Type consistency:**
- `ParsedArgs` `oneshot` variant defined in Task 1, used in Task 4. ✓
- `runTurn` signature `(text, ctx, opts?: { silent?: boolean }) => Promise<string | null>` defined in Task 3, called with three args in Task 4. ✓
- `MainDeps.createOllama` defined in Task 4, used in Task 4 tests. ✓
- `withTempConfig` from `test/helpers/tmp.ts` returns `{ path, cleanup }` — matches actual helper. ✓
- `FakeOllama.enqueueNonStream` accepts `FakeMessage` — matches actual helper. ✓ (Test for `thinking` field uses an explicit cast since `FakeMessage` doesn't model it; this is documented inline.)

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-04-26-oneshot-prompt-mode.md`. Two execution options:

1. **Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.
2. **Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints.

Which approach?

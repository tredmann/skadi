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

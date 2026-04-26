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

describe("runTurn — zero-tool turn", () => {
  it("appends user message, asks ollama, prints the final reply, appends assistant", async () => {
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "hello world" });

    pool = await emptyPool();
    const history: Message[] = [];
    const ctx = ctxFor(ollama, pool, history);

    await runTurn("hi", ctx);

    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({ role: "user", content: "hi" });
    expect(history[1]).toMatchObject({ role: "assistant", content: "hello world" });

    // Single non-streaming ollama call — no streaming re-issue.
    expect(ollama.calls.map((c) => c.stream)).toEqual([false]);
    stdoutSpy.mockRestore();
  });
});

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

    await runTurn("echo hello", ctxFor(ollama, pool, []));
    expect(received).toEqual({ v: "hello" });
    stdoutSpy.mockRestore();
  });
});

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

  it("throws in silent mode when model returns no content and no thinking", async () => {
    pool = await emptyPool();
    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "" });

    const history: Message[] = [];
    await expect(
      runTurn("hi", ctxFor(ollama, pool, history), { silent: true }),
    ).rejects.toThrow(/model returned no response/);
    expect(history).toEqual([]); // rolled back
  });
});

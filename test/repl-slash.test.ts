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

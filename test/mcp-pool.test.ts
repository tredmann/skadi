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

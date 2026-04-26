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

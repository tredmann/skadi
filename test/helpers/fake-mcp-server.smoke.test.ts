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

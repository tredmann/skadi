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

/**
 * Creates and configures a fresh Server+Transport pair for a single stateless request.
 *
 * NOTE (SDK divergence): In @modelcontextprotocol/sdk v1.29 the stateless transport
 * (`sessionIdGenerator: undefined`) throws if reused across more than one request
 * ("Stateless transport cannot be reused across requests"). Therefore we create a
 * new Server+Transport per HTTP request rather than sharing one pair for the lifetime
 * of the fake server.
 */
function buildMcpServer(
  name: string,
  tools: Map<string, { tool: Tool; impl: FakeToolImpl }>,
): { server: Server; transport: StreamableHTTPServerTransport } {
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
    sessionIdGenerator: undefined, // stateless mode
  });

  return { server, transport };
}

export async function startFakeMcpServer(name = "fake-mcp"): Promise<FakeMcpServer> {
  const tools = new Map<string, { tool: Tool; impl: FakeToolImpl }>();

  const http: HttpServer = createServer(async (req, res) => {
    // Create a fresh server+transport pair per request (required in stateless mode).
    const { server, transport } = buildMcpServer(name, tools);
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String((err as Error).message));
    } finally {
      // Clean up after each request; errors here are non-fatal.
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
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
    },
  };
}

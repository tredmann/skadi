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
 * Creates a fresh Server+Transport for a single stateless request.
 *
 * NOTE (SDK divergence): @modelcontextprotocol/sdk v1.29's stateless
 * StreamableHTTPServerTransport refuses to be reused across requests
 * ("Stateless transport cannot be reused across requests"), so we build
 * a new pair per incoming HTTP request. The tool registry is shared
 * across requests via the closure on `tools`.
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
  let inFlight = 0;
  let drainResolvers: Array<() => void> = [];

  const onRequestDone = () => {
    inFlight--;
    if (inFlight === 0 && drainResolvers.length) {
      const resolvers = drainResolvers;
      drainResolvers = [];
      for (const r of resolvers) r();
    }
  };

  const http: HttpServer = createServer(async (req, res) => {
    inFlight++;
    const { server, transport } = buildMcpServer(name, tools);
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String((err as Error).message));
    } finally {
      // Close server BEFORE transport (server holds a reference to transport).
      await server.close().catch(() => undefined);
      await transport.close().catch(() => undefined);
      onRequestDone();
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
      // Stop accepting new connections.
      const httpClosed = new Promise<void>((resolve) => http.close(() => resolve()));
      // Forcibly drop existing keep-alive connections so http.close can resolve.
      http.closeAllConnections();
      // Wait for any in-flight handlers to complete their teardown.
      const drained = inFlight === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => drainResolvers.push(resolve));
      await Promise.all([httpClosed, drained]);
    },
  };
}

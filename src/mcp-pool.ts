import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ServerConfig } from "./config.js";
import * as ui from "./ui.js";

export type ToolMeta = {
  client: Client;
  serverName: string;
  originalName: string;
  description?: string;
  schema: unknown;
};

export type OllamaTool = {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters: unknown;
  };
};

export type ServerEntry = {
  name: string;
  status: "ok" | "failed";
  toolCount: number;
  failure?: string;
  tools: ToolMeta[];
};

export class McpPool {
  private constructor(
    private byNamespaced: Map<string, ToolMeta>,
    private servers: ServerEntry[],
    private clients: Client[],
    private silent: boolean,
  ) {}

  static async connect(
    configs: ServerConfig[],
    opts?: { silent?: boolean },
  ): Promise<McpPool> {
    const silent = opts?.silent === true;
    const byNamespaced = new Map<string, ToolMeta>();
    const servers: ServerEntry[] = [];
    const clients: Client[] = [];

    const results = await Promise.allSettled(
      configs.map((cfg) => connectOne(cfg)),
    );

    results.forEach((res, i) => {
      const cfg = configs[i]!;
      if (res.status === "rejected") {
        const reason = res.reason instanceof Error ? res.reason.message : String(res.reason);
        if (!silent) ui.printWarning(`mcp server '${cfg.name}' failed to connect: ${reason}`);
        servers.push({ name: cfg.name, status: "failed", toolCount: 0, failure: reason, tools: [] });
        return;
      }
      const { client, tools } = res.value;
      clients.push(client);
      const metas: ToolMeta[] = [];
      for (const t of tools) {
        const namespaced = `${cfg.name}__${t.name}`;
        const meta: ToolMeta = {
          client,
          serverName: cfg.name,
          originalName: t.name,
          description: t.description,
          schema: t.inputSchema,
        };
        if (byNamespaced.has(namespaced)) {
          if (!silent) ui.printWarning(`duplicate tool '${namespaced}' — keeping first`);
          continue;
        }
        byNamespaced.set(namespaced, meta);
        metas.push(meta);
      }
      servers.push({
        name: cfg.name,
        status: "ok",
        toolCount: metas.length,
        tools: metas,
      });
    });

    return new McpPool(byNamespaced, servers, clients, silent);
  }

  getOllamaTools(): OllamaTool[] {
    const out: OllamaTool[] = [];
    for (const [namespaced, meta] of this.byNamespaced) {
      out.push({
        type: "function",
        function: {
          name: namespaced,
          description: meta.description,
          parameters: meta.schema,
        },
      });
    }
    return out;
  }

  getServers(): ServerEntry[] {
    return [...this.servers];
  }

  async dispatch(
    namespacedName: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; content: Array<{ type: string; [k: string]: unknown }> }> {
    const meta = this.byNamespaced.get(namespacedName);
    if (!meta) {
      return {
        isError: true,
        content: [{ type: "text", text: `unknown tool: ${namespacedName}` }],
      };
    }
    try {
      const r = await meta.client.callTool({
        name: meta.originalName,
        arguments: args,
      });
      return r as { isError?: boolean; content: Array<{ type: string; [k: string]: unknown }> };
    } catch (err) {
      return {
        isError: true,
        content: [
          { type: "text", text: `tool error: ${(err as Error).message ?? String(err)}` },
        ],
      };
    }
  }

  async close(): Promise<void> {
    const closeResults = await Promise.allSettled(this.clients.map((c) => c.close()));
    closeResults.forEach((r, i) => {
      if (r.status === "rejected") {
        if (!this.silent) ui.printWarning(`error closing mcp client #${i}: ${(r.reason as Error).message}`);
      }
    });
    this.clients = [];
    this.byNamespaced.clear();
    this.servers = [];
  }
}

export function resolveServerHeaders(cfg: ServerConfig): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  if (cfg.auth) {
    switch (cfg.auth.type) {
      case "bearer":
        out["Authorization"] = `Bearer ${cfg.auth.token}`;
        break;
      case "api_key":
        out[cfg.auth.header] = cfg.auth.value;
        break;
      case "basic": {
        const encoded = Buffer.from(`${cfg.auth.username}:${cfg.auth.password}`, "utf8").toString("base64");
        out["Authorization"] = `Basic ${encoded}`;
        break;
      }
    }
  }
  if (cfg.headers) Object.assign(out, cfg.headers);
  return Object.keys(out).length > 0 ? out : undefined;
}

async function connectOne(cfg: ServerConfig): Promise<{
  client: Client;
  tools: Array<{ name: string; description?: string; inputSchema: unknown }>;
}> {
  const headers = resolveServerHeaders(cfg);
  const transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
    requestInit: headers ? { headers } : undefined,
  });
  const client = new Client({ name: "skadi", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  const list = await client.listTools();
  return {
    client,
    tools: list.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
  };
}

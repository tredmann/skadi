import { describe, it, expect, afterEach, vi } from "vitest";
import { McpPool, resolveServerHeaders } from "../src/mcp-pool.js";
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

describe("McpPool — failure handling", () => {
  it("warns and drops a server that fails to connect, keeps healthy ones", async () => {
    const warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const healthy = await makeServer();
    healthy.registerTool(
      { name: "ok", description: "", inputSchema: { type: "object" } },
      async () => ({ content: [{ type: "text", text: "yes" }] }),
    );

    pool = await McpPool.connect([
      { name: "good", url: healthy.url },
      { name: "bad", url: "http://127.0.0.1:1/nope" }, // port 1 will refuse
    ]);

    const summaries = pool.getServers();
    expect(summaries.find((s) => s.name === "good")?.status).toBe("ok");
    expect(summaries.find((s) => s.name === "bad")?.status).toBe("failed");

    const r = await pool.dispatch("good__ok", {});
    expect(r.isError).toBeFalsy();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("close() can be called twice without throwing", async () => {
    const s = await makeServer();
    pool = await McpPool.connect([{ name: "x", url: s.url }]);
    await pool.close();
    await expect(pool.close()).resolves.toBeUndefined();
  });
});

describe("resolveServerHeaders", () => {
  const base = { name: "x", url: "http://localhost/" };

  it("returns undefined when neither auth nor headers are set", () => {
    expect(resolveServerHeaders({ ...base })).toBeUndefined();
  });

  it("bearer auth produces Authorization: Bearer <token>", () => {
    expect(
      resolveServerHeaders({ ...base, auth: { type: "bearer", token: "abc" } }),
    ).toEqual({ Authorization: "Bearer abc" });
  });

  it("api_key auth uses the configured header name", () => {
    expect(
      resolveServerHeaders({
        ...base,
        auth: { type: "api_key", header: "x-api-key", value: "secret" },
      }),
    ).toEqual({ "x-api-key": "secret" });
  });

  it("basic auth produces Authorization: Basic <base64>", () => {
    const expected = Buffer.from("alice:hunter2", "utf8").toString("base64");
    expect(
      resolveServerHeaders({
        ...base,
        auth: { type: "basic", username: "alice", password: "hunter2" },
      }),
    ).toEqual({ Authorization: `Basic ${expected}` });
  });

  it("returns headers as-is when only headers are set", () => {
    expect(
      resolveServerHeaders({ ...base, headers: { "X-Trace-Id": "skadi" } }),
    ).toEqual({ "X-Trace-Id": "skadi" });
  });

  it("merges auth and headers; headers wins on collision", () => {
    expect(
      resolveServerHeaders({
        ...base,
        auth: { type: "bearer", token: "from-auth" },
        headers: { Authorization: "from-headers", "X-Trace-Id": "skadi" },
      }),
    ).toEqual({ Authorization: "from-headers", "X-Trace-Id": "skadi" });
  });
});

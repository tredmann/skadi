import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig, ConfigError } from "../src/config.js";
import { withTempConfig } from "./helpers/tmp.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function load(yaml: string) {
  const t = withTempConfig(yaml);
  cleanups.push(t.cleanup);
  return loadConfig(t.path);
}

describe("loadConfig", () => {
  it("parses a full config and applies defaults", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
`);
    expect(cfg.ollama.model).toBe("llama3.1");
    expect(cfg.ollama.max_tool_iterations).toBe(25);
    expect(cfg.ui.tool_result_max_chars).toBe(200);
    expect(cfg.mcp_servers).toHaveLength(1);
  });

  it("preserves user-provided overrides for max_tool_iterations and ui.tool_result_max_chars", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
  max_tool_iterations: 5
ui:
  tool_result_max_chars: 50
mcp_servers:
  - name: a
    url: https://example.com/a
`);
    expect(cfg.ollama.max_tool_iterations).toBe(5);
    expect(cfg.ui.tool_result_max_chars).toBe(50);
  });

  it("passes through ollama options and headers", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
  options:
    temperature: 0.7
    num_ctx: 8192
mcp_servers:
  - name: a
    url: https://example.com/a
    headers:
      Authorization: Bearer xyz
`);
    expect(cfg.ollama.options).toEqual({ temperature: 0.7, num_ctx: 8192 });
    expect(cfg.mcp_servers[0]!.headers).toEqual({ Authorization: "Bearer xyz" });
  });

  it("accepts ui.tool_result_max_chars: 0 (truncation disabled)", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
ui:
  tool_result_max_chars: 0
mcp_servers:
  - name: a
    url: https://example.com/a
`);
    expect(cfg.ui.tool_result_max_chars).toBe(0);
  });

  it("throws ConfigError when the file does not exist", () => {
    const missing = join(tmpdir(), "skadi-does-not-exist-" + Date.now() + ".yaml");
    expect(() => loadConfig(missing)).toThrow(ConfigError);
    expect(() => loadConfig(missing)).toThrow(/not found|ENOENT/i);
  });

  it("throws ConfigError on malformed YAML with line/column info", () => {
    expect(() => load("ollama: [unclosed")).toThrow(ConfigError);
    expect(() => load("ollama: [unclosed")).toThrow(/line \d+/i);
  });

  it("throws ConfigError when ollama.model is missing", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
mcp_servers:
  - name: a
    url: https://example.com/a
`),
    ).toThrow(/ollama\.model/);
  });

  it("throws ConfigError when mcp_servers is empty", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers: []
`),
    ).toThrow(/mcp_servers/);
  });

  it("throws ConfigError when a server name is invalid", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: weather__bad
    url: https://example.com/x
`),
    ).toThrow(/name/);
  });

  it("parses auth: bearer", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: bearer
      token: ghp_xxx
`);
    expect(cfg.mcp_servers[0]!.auth).toEqual({ type: "bearer", token: "ghp_xxx" });
  });

  it("parses auth: api_key", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: api_key
      header: x-api-key
      value: sk_live_xxx
`);
    expect(cfg.mcp_servers[0]!.auth).toEqual({
      type: "api_key",
      header: "x-api-key",
      value: "sk_live_xxx",
    });
  });

  it("parses auth: basic", () => {
    const cfg = load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: basic
      username: alice
      password: hunter2
`);
    expect(cfg.mcp_servers[0]!.auth).toEqual({
      type: "basic",
      username: "alice",
      password: "hunter2",
    });
  });

  it("rejects unknown auth.type", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: oauth
      token: x
`),
    ).toThrow(/auth/);
  });

  it("rejects auth.bearer with empty token", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: bearer
      token: ""
`),
    ).toThrow(/token/);
  });

  it("rejects auth.api_key missing required field", () => {
    expect(() =>
      load(`
ollama:
  host: http://localhost:11434
  model: llama3.1
mcp_servers:
  - name: a
    url: https://example.com/a
    auth:
      type: api_key
      header: x-api-key
`),
    ).toThrow(/value/);
  });
});

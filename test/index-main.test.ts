import { describe, it, expect, afterEach, vi } from "vitest";
import type { Ollama } from "ollama";
import { main } from "../src/index.js";
import { startFakeMcpServer, type FakeMcpServer } from "./helpers/fake-mcp-server.js";
import { FakeOllama } from "./helpers/fake-ollama.js";
import { withTempConfig } from "./helpers/tmp.js";

const servers: FakeMcpServer[] = [];
const cleanups: Array<() => void> = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (cleanups.length) cleanups.pop()!();
});

async function configWithFakeServer(): Promise<{ path: string; serverUrl: string }> {
  const s = await startFakeMcpServer("e2e");
  s.registerTool(
    {
      name: "get_weather",
      description: "weather",
      inputSchema: { type: "object", properties: { city: { type: "string" } } },
    },
    async (args) => ({ content: [{ type: "text", text: `sunny in ${args.city}` }] }),
  );
  servers.push(s);
  const cfg = withTempConfig(
    [
      "ollama:",
      "  host: http://127.0.0.1:11434",
      "  model: test-model",
      "mcp_servers:",
      "  - name: e2e",
      `    url: ${s.url}`,
      "",
    ].join("\n"),
  );
  cleanups.push(cfg.cleanup);
  return { path: cfg.path, serverUrl: s.url };
}

describe("main() — oneshot mode", () => {
  it("writes only the final answer to stdout and exits 0", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "hello there" });

    const code = await main(["--config", path, "--prompt", "hi"], {
      createOllama: () => ollama as unknown as Ollama,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("hello there\n");
    expect(stderrChunks.join("")).toBe("");

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("executes tool calls silently and prints only the final answer", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({
      role: "assistant",
      content: "",
      tool_calls: [{ function: { name: "e2e__get_weather", arguments: { city: "Berlin" } } }],
    });
    ollama.enqueueNonStream({ role: "assistant", content: "It's sunny in Berlin." });

    const code = await main(["--config", path, "--prompt", "weather"], {
      createOllama: () => ollama as unknown as Ollama,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("It's sunny in Berlin.\n");

    stdoutSpy.mockRestore();
  });

  it("exits 1 with stderr message when the chat fails", async () => {
    const { path } = await configWithFakeServer();
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const broken = {
      chat: () => {
        throw new Error("ollama down");
      },
    };

    const code = await main(["--config", path, "--prompt", "hi"], {
      createOllama: () => broken as unknown as Ollama,
    });

    expect(code).toBe(1);
    expect(stdoutChunks.join("")).toBe("");
    expect(stderrChunks.join("")).toMatch(/ollama down/);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("stays silent on stderr when an MCP server fails to connect", async () => {
    const cfg = withTempConfig(
      [
        "ollama:",
        "  host: http://127.0.0.1:11434",
        "  model: test-model",
        "mcp_servers:",
        "  - name: dead",
        "    url: http://127.0.0.1:1/mcp", // port 1 will be refused
        "",
      ].join("\n"),
    );
    cleanups.push(cfg.cleanup);

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const ollama = new FakeOllama();
    ollama.enqueueNonStream({ role: "assistant", content: "answered without tools" });

    const code = await main(["--config", cfg.path, "--prompt", "hi"], {
      createOllama: () => ollama as unknown as Ollama,
    });

    expect(code).toBe(0);
    expect(stdoutChunks.join("")).toBe("answered without tools\n");
    expect(stderrChunks.join("")).toBe("");

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("exits 1 with empty prompt before connecting any pool", async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const code = await main(["--prompt", ""]);
    expect(code).toBe(1);
    expect(stdoutChunks.join("")).toBe("");
    expect(stderrChunks.join("")).toMatch(/--prompt requires non-empty text/);

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });

  it("exits 1 with stderr message when config file is missing", async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrChunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
      });

    const code = await main([
      "--config",
      "/nonexistent/skadi-config-that-does-not-exist.yaml",
      "--prompt",
      "hi",
    ]);

    expect(code).toBe(1);
    expect(stdoutChunks.join("")).toBe("");
    expect(stderrChunks.join("").length).toBeGreaterThan(0); // some error message

    stdoutSpy.mockRestore();
    stderrSpy.mockRestore();
  });
});

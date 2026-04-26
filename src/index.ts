#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { Ollama } from "ollama";
import { loadConfig, ConfigError } from "./config.js";
import { McpPool } from "./mcp-pool.js";
import * as ui from "./ui.js";
import { runRepl } from "./index-repl.js";

export type ParsedArgs =
  | { kind: "run"; configPath: string }
  | { kind: "oneshot"; configPath: string; prompt: string }
  | { kind: "help" }
  | { kind: "error"; message: string };

export function parseArgs(argv: string[]): ParsedArgs {
  let configPath = "./config.yaml";
  let prompt: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--help" || a === "-h") return { kind: "help" };
    if (a === "--config" || a === "-c") {
      const v = argv[i + 1];
      if (!v) return { kind: "error", message: `${a} requires a path` };
      configPath = v;
      i++;
      continue;
    }
    if (a === "--prompt" || a === "-p") {
      const v = argv[i + 1];
      if (!v) return { kind: "error", message: "--prompt requires non-empty text" };
      prompt = v;
      i++;
      continue;
    }
    return { kind: "error", message: `unknown argument: ${a}` };
  }
  if (prompt !== null) return { kind: "oneshot", configPath, prompt };
  return { kind: "run", configPath };
}

export function formatHelp(): string {
  return [
    "skadi — console MCP chat client",
    "",
    "Usage:",
    "  npm start                              # uses ./config.yaml",
    "  npm start -- --config foo.yaml         # custom config path",
    '  npm start -- --prompt "your question"  # one-shot mode (prints answer to stdout)',
    "",
    "Options:",
    "  -c, --config <path>    path to YAML config (default ./config.yaml)",
    "  -p, --prompt <text>    one-shot mode: send a single prompt and exit",
    "  -h, --help             show this help",
    "",
    "Slash commands inside the REPL:",
    "  /exit    quit",
    "  /clear   reset history (re-seeds system prompt if configured)",
    "  /tools   list tools grouped by server",
    "  /help    show this command list",
    "",
  ].join("\n");
}

export type MainDeps = {
  createOllama?: (host: string) => Ollama;
};

export async function main(argv: string[], deps: MainDeps = {}): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    process.stdout.write(formatHelp());
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(parsed.message + "\n\n" + formatHelp());
    return 1;
  }

  let config;
  try {
    config = loadConfig(parsed.configPath);
  } catch (err) {
    if (err instanceof ConfigError) {
      ui.printError(err.message);
    } else {
      ui.printError((err as Error).message ?? String(err));
    }
    return 1;
  }

  const makeOllama = deps.createOllama ?? ((host: string) => new Ollama({ host }));

  if (parsed.kind === "oneshot") {
    const pool = await McpPool.connect(config.mcp_servers, { silent: true });
    try {
      const ollama = makeOllama(config.ollama.host);
      const history = config.ollama.system
        ? [{ role: "system" as const, content: config.ollama.system }]
        : [];
      const { runTurn } = await import("./chat.js");
      try {
        const answer = await runTurn(
          parsed.prompt,
          {
            ollama,
            model: config.ollama.model,
            options: config.ollama.options,
            pool,
            history,
            maxToolIterations: config.ollama.max_tool_iterations,
            toolResultMaxChars: config.ui.tool_result_max_chars,
          },
          { silent: true },
        );
        if (answer === null) {
          // runTurn in silent mode always returns a string or throws; null is unreachable.
          ui.printError("unexpected null response");
          return 1;
        }
        process.stdout.write(answer + "\n");
        return 0;
      } catch (err) {
        ui.printError((err as Error).message ?? String(err));
        return 1;
      }
    } finally {
      await pool.close();
    }
  }

  // parsed.kind === "run"
  const pool = await McpPool.connect(config.mcp_servers);
  try {
    ui.printBanner({
      model: config.ollama.model,
      host: config.ollama.host,
      servers: pool.getServers().map((s) => ({
        name: s.name,
        status: s.status,
        toolCount: s.toolCount,
        failure: s.failure,
      })),
    });

    const ollama = makeOllama(config.ollama.host);
    await runRepl({ config, pool, ollama });
  } finally {
    await pool.close();
  }
  return 0;
}

// Only run when invoked as the entry point.
const isEntry = fileURLToPath(import.meta.url) === process.argv[1];
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      ui.printError((err as Error).message ?? String(err));
      process.exit(1);
    },
  );
}

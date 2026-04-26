import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import chalk from "chalk";
import { Ollama } from "ollama";
import type { Config } from "./config.js";
import type { McpPool } from "./mcp-pool.js";
import { runTurn, type Message } from "./chat.js";
import * as ui from "./ui.js";

export type ReplState = {
  history: Message[];
  systemPrompt?: string;
};

export type SlashContext = { state: ReplState; pool: McpPool };
export type SlashResult = "continue" | "exit";

export async function handleSlash(line: string, ctx: SlashContext): Promise<SlashResult> {
  const trimmed = line.trim();
  switch (trimmed) {
    case "/exit":
      return "exit";

    case "/clear":
      ctx.state.history = ctx.state.systemPrompt
        ? [{ role: "system", content: ctx.state.systemPrompt }]
        : [];
      return "continue";

    case "/tools":
      printTools(ctx.pool);
      return "continue";

    case "/help":
      printSlashHelp();
      return "continue";

    default:
      ui.printError(`unknown command: ${trimmed}`);
      return "continue";
  }
}

function printTools(pool: McpPool): void {
  const servers = pool.getServers();
  if (servers.length === 0) {
    process.stdout.write("(no servers connected)\n");
    return;
  }
  for (const s of servers) {
    process.stdout.write(chalk.bold(`${s.name}`) + ` (${s.status})\n`);
    if (s.tools.length === 0) {
      process.stdout.write("  (no tools)\n");
      continue;
    }
    for (const t of s.tools) {
      const desc = t.description ? ` — ${t.description}` : "";
      process.stdout.write(`  ${t.serverName}__${t.originalName}${desc}\n`);
    }
  }
}

function printSlashHelp(): void {
  const lines = [
    "/exit    quit the REPL",
    "/clear   reset conversation history",
    "/tools   list tools grouped by server",
    "/help    show this help",
  ];
  for (const l of lines) process.stdout.write(l + "\n");
}

export async function runRepl(args: { config: Config; pool: McpPool; ollama: Ollama }): Promise<void> {
  const { config, pool, ollama } = args;
  const state: ReplState = {
    history: config.ollama.system ? [{ role: "system", content: config.ollama.system }] : [],
    systemPrompt: config.ollama.system,
  };

  const rl = readline.createInterface({ input, output, prompt: chalk.green("❯ ") });

  let closed = false;
  const teardown = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    rl.close();
    await pool.close();
  };

  process.on("SIGINT", () => {
    process.stdout.write("\n");
    teardown().finally(() => process.exit(0));
  });

  rl.prompt();
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) {
      rl.prompt();
      continue;
    }
    ui.printBlankLine();
    if (line.startsWith("/")) {
      const r = await handleSlash(line, { state, pool });
      if (r === "exit") break;
      rl.prompt();
      continue;
    }
    try {
      await runTurn(line, {
        ollama,
        model: config.ollama.model,
        options: config.ollama.options,
        pool,
        history: state.history,
        maxToolIterations: config.ollama.max_tool_iterations,
        toolResultMaxChars: config.ui.tool_result_max_chars,
      });
    } catch (err) {
      ui.printError((err as Error).message ?? String(err));
    }
    rl.prompt();
  }

  await teardown();
}

import chalk from "chalk";

export type ServerSummary = {
  name: string;
  status: "ok" | "failed";
  toolCount: number;
  failure?: string;
};

export function truncate(s: string, max: number): string {
  if (max <= 0) return s;
  if (s.length <= max) return s;
  return s.slice(0, max) + "…";
}

export function printBanner(opts: { model: string; host: string; servers: ServerSummary[] }): void {
  process.stdout.write(chalk.bold(`model: ${opts.model}\n`));
  process.stdout.write(`host:  ${opts.host}\n`);
  for (const s of opts.servers) {
    if (s.status === "ok") {
      process.stdout.write(chalk.green(`✓ ${s.name} (${s.toolCount} tools)\n`));
    } else {
      process.stdout.write(chalk.yellow(`✗ ${s.name} — failed: ${s.failure ?? "unknown"}\n`));
    }
  }
  process.stdout.write("\n");
}

export function renderToolCall(name: string, args: unknown, maxChars: number): void {
  const argsText = truncate(safeStringify(args), maxChars);
  process.stdout.write(chalk.dim(`→ ${name}(${argsText})\n`));
}

export function renderToolResult(text: string, maxChars: number): void {
  const out = truncate(text, maxChars);
  process.stdout.write(chalk.dim(`  ${out}\n`));
}

export function printAssistantPrefix(): void {
  process.stdout.write(chalk.red("▌ "));
}

export function printAssistantChunk(text: string): void {
  process.stdout.write(text);
}

export function printAssistantEnd(): void {
  process.stdout.write("\n\n");
}

export function printBlankLine(): void {
  process.stdout.write("\n");
}

export function printWarning(msg: string): void {
  process.stderr.write(chalk.yellow(`warning: ${msg}\n`));
}

export function printError(msg: string): void {
  process.stderr.write(chalk.red(`error: ${msg}\n`));
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

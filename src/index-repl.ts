import type { Config } from "./config.js";
import type { McpPool } from "./mcp-pool.js";
import type { Ollama } from "ollama";

export async function runRepl(_args: { config: Config; pool: McpPool; ollama: Ollama }): Promise<void> {
  // Implemented in the next task.
  throw new Error("runRepl not yet implemented");
}

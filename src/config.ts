import { readFileSync } from "node:fs";
import YAML from "yaml";
import { z } from "zod";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const AuthSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bearer"),
    token: z.string().min(1),
  }),
  z.object({
    type: z.literal("api_key"),
    header: z.string().min(1),
    value: z.string().min(1),
  }),
  z.object({
    type: z.literal("basic"),
    username: z.string().min(1),
    password: z.string().min(1),
  }),
]);

const ServerConfigSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/, "must match /^[a-zA-Z0-9_-]+$/")
    .refine((s) => !s.includes("__"), "must not contain '__' (used as namespace separator)"),
  url: z.string().url(),
  auth: AuthSchema.optional(),
  headers: z.record(z.string()).optional(),
});

const ConfigSchema = z.object({
  ollama: z.object({
    host: z.string().url(),
    model: z.string().min(1),
    system: z.string().optional(),
    options: z.record(z.unknown()).optional(),
    max_tool_iterations: z.number().int().positive().default(25),
  }),
  ui: z
    .object({
      tool_result_max_chars: z.number().int().nonnegative().default(200),
    })
    .default({ tool_result_max_chars: 200 }),
  mcp_servers: z.array(ServerConfigSchema).min(1, "mcp_servers must have at least one entry"),
});

export type Config = z.infer<typeof ConfigSchema>;
export type ServerConfig = z.infer<typeof ServerConfigSchema>;

export function loadConfig(path: string): Config {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    const msg =
      (err as NodeJS.ErrnoException).code === "ENOENT"
        ? `config file not found: ${path}`
        : `failed to read ${path}: ${(err as Error).message}`;
    throw new ConfigError(msg);
  }

  let parsed: unknown;
  try {
    parsed = YAML.parse(raw);
  } catch (err) {
    throw new ConfigError(`invalid YAML in ${path}: ${(err as Error).message}`);
  }

  const result = ConfigSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("\n");
    throw new ConfigError(`invalid config in ${path}:\n${issues}`);
  }
  return result.data;
}

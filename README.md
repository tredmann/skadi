# skadi

Console MCP chat client — chat with a local Ollama model that can call tools from one or more HTTP-based MCP (Model Context Protocol) servers.

## Install

```bash
npm install
```

## Try it locally (no external MCP server needed)

A bundled fake weather server lets you exercise the full pipeline immediately. Run it in one terminal and skadi in another:

```bash
# terminal 1 — listens on http://127.0.0.1:7333/mcp
npm run fake-weather

# terminal 2
npm start
```

The example `config.yaml` already points at the fake server with the matching `x-api-key` (`dev-key-123`). Try `/tools` to see `get_weather`, `get_forecast`, `list_cities`, then ask "what's the weather in Berlin?".

## Configure

Copy the example config and edit it:

```bash
cp config.example.yaml config.yaml
```

`config.yaml` is gitignored — safe place for auth tokens. Schema details are documented in `docs/superpowers/specs/2026-04-26-console-mcp-chat-client-design.md`.

Minimum config:

```yaml
ollama:
  host: http://localhost:11434
  model: llama3.1

mcp_servers:
  - name: weather
    url: https://example.com/mcp/weather
```

### Auth

Each `mcp_servers` entry takes an optional `auth:` block. Three types:

```yaml
mcp_servers:
  # Bearer token — most common.
  - name: github
    url: https://api.example.com/mcp
    auth:
      type: bearer
      token: ghp_xxx

  # API key in a custom header.
  - name: weather
    url: https://weather.example.com/mcp
    auth:
      type: api_key
      header: x-api-key
      value: sk_live_xxx

  # HTTP Basic.
  - name: legacy
    url: https://legacy.example.com/mcp
    auth:
      type: basic
      username: alice
      password: hunter2
```

For anything else (custom non-auth headers, multiple headers at once, or auth schemes not listed above), use the raw `headers:` escape hatch:

```yaml
  - name: custom
    url: https://other.example.com/mcp
    headers:
      Authorization: Bearer literal-token
      X-Trace-Id: skadi
```

If both `auth:` and `headers:` are set on the same server, entries in `headers:` win on key collision.

OAuth 2.1 / PKCE (the MCP spec's recommendation for public servers) is not supported yet — use the raw `headers:` block with a pre-acquired access token, or open an issue.

## Run

```bash
npm start                        # uses ./config.yaml
npm start -- --config foo.yaml   # custom config path
```

On startup you'll see a banner with the model in use and one line per MCP server (✓ ok / ✗ failed). Failed servers are warnings, not fatal.

The REPL uses two visual markers:

- `❯` (green) — your input prompt
- `❚` (red) — assistant output

Tool calls show as dimmed `→ server__tool({...})` lines followed by a dimmed truncated result. If the response is empty, skadi falls back to the model's `thinking` field (some reasoning models like `gemma4` put their final answer there).

### One-shot mode

For scripts and pipelines, pass `--prompt` to send a single question and exit. Stdout receives only the model's final answer (no banner, no tool traces, no ANSI color):

```bash
npm start -- --prompt "What is the weather in Berlin?"
# → It's sunny in Berlin.
```

Tool calls still execute under the hood; you just don't see them. Errors go to stderr; the process exits with code `1` on failure.

## Slash commands

| Command  | Effect                                              |
| -------- | --------------------------------------------------- |
| `/exit`  | close all MCP connections and quit                  |
| `/clear` | reset conversation history (system prompt re-seeds) |
| `/tools` | list every available tool grouped by server         |
| `/help`  | show the command list                               |

`Ctrl+C` is treated the same as `/exit`.

## Develop

```bash
npm test            # run the vitest suite
npm run test:watch  # vitest in watch mode
npm run typecheck   # strict tsc, no emit
npm run fake-weather  # local MCP server for manual testing
```

The test suite spins up a real in-process MCP server on a random port and stubs the Ollama client, so no external services are needed.

Source layout:

```
src/
├── index.ts          # CLI entry, arg parsing
├── index-repl.ts     # readline loop, slash commands, signal handling
├── config.ts         # YAML + zod loader
├── mcp-pool.ts       # multi-server MCP connection, namespacing, dispatch
├── chat.ts           # tool-call loop and final-answer rendering
└── ui.ts             # chalk-based terminal output helpers
```

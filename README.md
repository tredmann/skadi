# skadi

Console MCP chat client — chat with a local Ollama model that can call tools from one or more HTTP-based MCP (Model Context Protocol) servers.

## Install

```bash
npm install
```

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

## Run

```bash
npm start                        # uses ./config.yaml
npm start -- --config foo.yaml   # custom config path
```

On startup you'll see a banner with the model in use and one line per MCP server (✓ ok / ✗ failed). Failed servers are warnings, not fatal.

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
npm test         # run the vitest suite
npm run typecheck
```

The test suite spins up a real in-process MCP server on a random port and stubs the Ollama client, so no external services are needed.

#!/usr/bin/env node
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

const PORT = Number(process.env.PORT ?? 7333);
const API_KEY = process.env.WEATHER_API_KEY ?? "dev-key-123";
const AUTH_HEADER = "x-api-key";

type CityWeather = { temp: number; condition: string; humidity: number };

const CITIES: Record<string, CityWeather> = {
  Berlin: { temp: 12, condition: "cloudy", humidity: 78 },
  London: { temp: 9, condition: "rainy", humidity: 88 },
  Tokyo: { temp: 18, condition: "sunny", humidity: 55 },
  "New York": { temp: 15, condition: "partly cloudy", humidity: 62 },
  Paris: { temp: 14, condition: "overcast", humidity: 70 },
  Sydney: { temp: 22, condition: "sunny", humidity: 50 },
};

const TOOLS: Tool[] = [
  {
    name: "get_weather",
    description: "Get the current weather for a city (temperature, condition, humidity).",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "City name, e.g. 'Berlin'" },
      },
      required: ["city"],
    },
  },
  {
    name: "get_forecast",
    description: "Get a multi-day weather forecast for a city.",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "City name" },
        days: {
          type: "number",
          description: "Number of forecast days (1–7), defaults to 3",
        },
      },
      required: ["city"],
    },
  },
  {
    name: "list_cities",
    description: "List the cities for which weather data is available.",
    inputSchema: { type: "object", properties: {} },
  },
];

function findCity(name: string): { canonical: string; data: CityWeather } | null {
  const target = name.trim().toLowerCase();
  for (const [canonical, data] of Object.entries(CITIES)) {
    if (canonical.toLowerCase() === target) return { canonical, data };
  }
  return null;
}

function getWeather(city: string) {
  const found = findCity(city);
  if (!found) {
    return {
      content: [
        {
          type: "text",
          text: `No weather data for "${city}". Available: ${Object.keys(CITIES).join(", ")}.`,
        },
      ],
    };
  }
  const { canonical, data } = found;
  return {
    content: [
      {
        type: "text",
        text: `${canonical}: ${data.temp}°C, ${data.condition}, ${data.humidity}% humidity`,
      },
    ],
  };
}

function getForecast(city: string, days: number) {
  const found = findCity(city);
  if (!found) {
    return {
      content: [
        {
          type: "text",
          text: `No forecast for "${city}". Available: ${Object.keys(CITIES).join(", ")}.`,
        },
      ],
    };
  }
  const n = Math.max(1, Math.min(7, days));
  const conditions = ["sunny", "partly cloudy", "cloudy", "light rain", "windy"];
  const lines = [`${n}-day forecast for ${found.canonical}:`];
  for (let i = 0; i < n; i++) {
    const t = found.data.temp + ((i * 7) % 11) - 5;
    const c = conditions[(found.canonical.length + i) % conditions.length];
    lines.push(`  Day ${i + 1}: ${t}°C, ${c}`);
  }
  return { content: [{ type: "text", text: lines.join("\n") }] };
}

function listCities() {
  return {
    content: [
      {
        type: "text",
        text: `Available cities: ${Object.keys(CITIES).join(", ")}`,
      },
    ],
  };
}

function buildServer(): { server: Server; transport: StreamableHTTPServerTransport } {
  const server = new Server(
    { name: "fake-weather", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    switch (req.params.name) {
      case "get_weather":
        return getWeather(String(args.city ?? ""));
      case "get_forecast":
        return getForecast(String(args.city ?? ""), Number(args.days ?? 3));
      case "list_cities":
        return listCities();
      default:
        return {
          isError: true,
          content: [{ type: "text", text: `unknown tool: ${req.params.name}` }],
        };
    }
  });

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  return { server, transport };
}

const http: HttpServer = createServer(async (req, res) => {
  const provided = req.headers[AUTH_HEADER];
  if (provided !== API_KEY) {
    res.writeHead(401, { "Content-Type": "text/plain", "WWW-Authenticate": `ApiKey header="${AUTH_HEADER}"` });
    res.end(`missing or invalid ${AUTH_HEADER} header\n`);
    return;
  }

  const { server, transport } = buildServer();
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (err) {
    if (!res.headersSent) res.writeHead(500);
    res.end(String((err as Error).message));
  } finally {
    await server.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  }
});

http.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`fake-weather MCP server listening on http://127.0.0.1:${PORT}/mcp\n`);
  process.stdout.write(`auth: ${AUTH_HEADER}: ${API_KEY}  (override with WEATHER_API_KEY=...)\n`);
  process.stdout.write(`tools: ${TOOLS.map((t) => t.name).join(", ")}\n`);
  process.stdout.write(`cities: ${Object.keys(CITIES).join(", ")}\n`);
  process.stdout.write(`press Ctrl+C to stop.\n`);
});

const shutdown = (signal: string) => {
  process.stdout.write(`\nreceived ${signal}, shutting down...\n`);
  http.closeAllConnections();
  http.close(() => process.exit(0));
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

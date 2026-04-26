import type { Ollama } from "ollama";
import type { McpPool, OllamaTool } from "./mcp-pool.js";
import * as ui from "./ui.js";

export type ToolContentPart =
  | { type: "text"; text: string }
  | { type: string; [key: string]: unknown };

export type ToolResult = {
  isError?: boolean;
  content: ToolContentPart[];
};

export function stringifyToolResult(result: ToolResult): string {
  const text = result.content
    .map((part) =>
      part.type === "text" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : JSON.stringify(part),
    )
    .join("\n");
  return result.isError ? `Error: ${text}` : text;
}

export type Message =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] }
  | { role: "tool"; content: string };

export type AssistantToolCall = {
  function: { name: string; arguments: Record<string, unknown> };
};

export type ChatContext = {
  ollama: Ollama;
  model: string;
  options?: Record<string, unknown>;
  pool: McpPool;
  history: Message[];
  maxToolIterations: number;
  toolResultMaxChars: number;
};

export async function runTurn(userText: string, ctx: ChatContext): Promise<void> {
  const rollbackPoint = ctx.history.length;
  ctx.history.push({ role: "user", content: userText });

  let final: { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] } | null = null;

  try {
    for (let i = 0; i < ctx.maxToolIterations; i++) {
      const tools: OllamaTool[] = ctx.pool.getOllamaTools();
      const res = (await ctx.ollama.chat({
        model: ctx.model,
        messages: ctx.history as unknown as Message[],
        tools: tools.length ? (tools as unknown as Parameters<typeof ctx.ollama.chat>[0]["tools"]) : undefined,
        options: ctx.options,
        stream: false,
      })) as { message: { role: "assistant"; content: string; tool_calls?: AssistantToolCall[] } };

      const msg = res.message;
      ctx.history.push({ role: "assistant", content: msg.content, tool_calls: msg.tool_calls });

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          const args = call.function.arguments;
          ui.renderToolCall(call.function.name, args, ctx.toolResultMaxChars);
          const result = await ctx.pool.dispatch(call.function.name, args);
          const text = stringifyToolResult(result);
          ui.renderToolResult(text, ctx.toolResultMaxChars);
          ctx.history.push({ role: "tool", content: text });
        }
        continue;
      }

      final = ctx.history[ctx.history.length - 1] as unknown as typeof final;
      ctx.history.pop();
      break;
    }

    if (!final) {
      ui.printError("max tool iterations reached");
      ctx.history.length = rollbackPoint;
      return;
    }

    ui.printAssistantPrefix();
    let streamed = "";
    const streamTools = ctx.pool.getOllamaTools();
    const stream = (await ctx.ollama.chat({
      model: ctx.model,
      messages: ctx.history as unknown as Message[],
      tools: streamTools.length ? (streamTools as unknown as Parameters<typeof ctx.ollama.chat>[0]["tools"]) : undefined,
      options: ctx.options,
      stream: true,
    })) as AsyncIterable<{ message: { content?: string }; done?: boolean }>;

    for await (const chunk of stream) {
      const piece = chunk.message?.content ?? "";
      if (piece) {
        streamed += piece;
        ui.printAssistantChunk(piece);
      }
    }
    ui.printAssistantEnd();

    ctx.history.push({ role: "assistant", content: streamed });
  } catch (err) {
    ui.printError((err as Error).message ?? String(err));
    ctx.history.length = rollbackPoint;
  }
}

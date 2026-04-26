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

export async function runTurn(
  userText: string,
  ctx: ChatContext,
  opts?: { silent?: boolean },
): Promise<string | null> {
  const silent = opts?.silent === true;
  const rollbackPoint = ctx.history.length;
  ctx.history.push({ role: "user", content: userText });

  type FinalAssistant = {
    role: "assistant";
    content: string;
    thinking?: string;
    tool_calls?: AssistantToolCall[];
  };
  let final: FinalAssistant | null = null;

  try {
    for (let i = 0; i < ctx.maxToolIterations; i++) {
      const tools: OllamaTool[] = ctx.pool.getOllamaTools();
      const res = (await ctx.ollama.chat({
        model: ctx.model,
        messages: ctx.history as unknown as Message[],
        tools: tools.length ? (tools as unknown as Parameters<typeof ctx.ollama.chat>[0]["tools"]) : undefined,
        options: ctx.options,
        stream: false,
      })) as { message: FinalAssistant };

      const msg = res.message;
      ctx.history.push({ role: "assistant", content: msg.content, tool_calls: msg.tool_calls });

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        for (const call of msg.tool_calls) {
          const args = call.function.arguments;
          if (!silent) ui.renderToolCall(call.function.name, args, ctx.toolResultMaxChars);
          const result = await ctx.pool.dispatch(call.function.name, args);
          const text = stringifyToolResult(result);
          if (!silent) ui.renderToolResult(text, ctx.toolResultMaxChars);
          ctx.history.push({ role: "tool", content: text });
        }
        if (!silent) ui.printBlankLine();
        continue;
      }

      final = msg;
      ctx.history.pop();
      break;
    }

    if (!final) {
      ctx.history.length = rollbackPoint;
      if (silent) throw new Error("max tool iterations reached");
      ui.printError("max tool iterations reached");
      return null;
    }

    // Print the buffered final answer. Reasoning models (gemma4 etc.) sometimes
    // emit their answer in `thinking` instead of `content`; fall back to that.
    const hasContent = !!final.content?.trim();
    const hasThinking = !!final.thinking?.trim();

    if (!hasContent && !hasThinking && silent) {
      ctx.history.length = rollbackPoint;
      throw new Error("model returned no response");
    }

    const visible = hasContent
      ? final.content
      : hasThinking
        ? final.thinking!
        : "(no response)";

    if (!silent) {
      ui.printAssistantPrefix();
      ui.printAssistantChunk(visible);
      ui.printAssistantEnd();
    }

    ctx.history.push({ role: "assistant", content: visible });
    return visible;
  } catch (err) {
    ctx.history.length = rollbackPoint;
    if (silent) throw err;
    ui.printError((err as Error).message ?? String(err));
    return null;
  }
}

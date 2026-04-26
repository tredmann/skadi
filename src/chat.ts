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

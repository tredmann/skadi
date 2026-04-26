import { describe, it, expect } from "vitest";
import { stringifyToolResult } from "../src/chat.js";

describe("stringifyToolResult", () => {
  it("joins text parts with newlines", () => {
    expect(
      stringifyToolResult({
        content: [
          { type: "text", text: "line one" },
          { type: "text", text: "line two" },
        ],
      }),
    ).toBe("line one\nline two");
  });

  it("JSON-stringifies non-text parts", () => {
    expect(
      stringifyToolResult({
        content: [{ type: "image", data: "abc", mimeType: "image/png" }],
      }),
    ).toBe('{"type":"image","data":"abc","mimeType":"image/png"}');
  });

  it("prefixes errors with 'Error: '", () => {
    expect(
      stringifyToolResult({
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
    ).toBe("Error: boom");
  });

  it("handles empty content", () => {
    expect(stringifyToolResult({ content: [] })).toBe("");
    expect(stringifyToolResult({ isError: true, content: [] })).toBe("Error: ");
  });
});

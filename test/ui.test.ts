import { describe, it, expect } from "vitest";
import { truncate } from "../src/ui.js";

describe("truncate", () => {
  it("returns the string unchanged when shorter than max", () => {
    expect(truncate("hello", 10)).toBe("hello");
  });

  it("returns the string unchanged when equal to max", () => {
    expect(truncate("hello", 5)).toBe("hello");
  });

  it("cuts and appends an ellipsis when longer than max", () => {
    expect(truncate("hello world", 5)).toBe("hello…");
  });

  it("treats max <= 0 as disabled and returns input unchanged", () => {
    expect(truncate("hello world", 0)).toBe("hello world");
    expect(truncate("hello world", -1)).toBe("hello world");
  });
});

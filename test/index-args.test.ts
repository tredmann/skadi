import { describe, it, expect } from "vitest";
import { parseArgs, formatHelp } from "../src/index.js";

describe("parseArgs", () => {
  it("defaults to ./config.yaml", () => {
    expect(parseArgs([])).toEqual({ kind: "run", configPath: "./config.yaml" });
  });

  it("accepts --config <path>", () => {
    expect(parseArgs(["--config", "x.yaml"])).toEqual({ kind: "run", configPath: "x.yaml" });
  });

  it("accepts -c <path>", () => {
    expect(parseArgs(["-c", "y.yaml"])).toEqual({ kind: "run", configPath: "y.yaml" });
  });

  it("accepts --help and -h", () => {
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["-h"])).toEqual({ kind: "help" });
  });

  it("rejects unknown flags", () => {
    expect(parseArgs(["--what"]).kind).toBe("error");
  });

  it("rejects --config with no value", () => {
    expect(parseArgs(["--config"]).kind).toBe("error");
  });

  it("accepts --prompt <text>", () => {
    expect(parseArgs(["--prompt", "hello"])).toEqual({
      kind: "oneshot",
      configPath: "./config.yaml",
      prompt: "hello",
    });
  });

  it("accepts -p <text>", () => {
    expect(parseArgs(["-p", "hi"])).toEqual({
      kind: "oneshot",
      configPath: "./config.yaml",
      prompt: "hi",
    });
  });

  it("combines --prompt with --config in either order", () => {
    expect(parseArgs(["-p", "hi", "--config", "foo.yaml"])).toEqual({
      kind: "oneshot",
      configPath: "foo.yaml",
      prompt: "hi",
    });
    expect(parseArgs(["--config", "bar.yaml", "--prompt", "hi"])).toEqual({
      kind: "oneshot",
      configPath: "bar.yaml",
      prompt: "hi",
    });
  });

  it("rejects --prompt with no value", () => {
    const r = parseArgs(["--prompt"]);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.message).toMatch(/--prompt requires non-empty text/);
  });

  it("rejects --prompt with empty string", () => {
    const r = parseArgs(["--prompt", ""]);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.message).toMatch(/--prompt requires non-empty text/);
  });

  it("--help still wins over --prompt", () => {
    expect(parseArgs(["--prompt", "hi", "--help"])).toEqual({ kind: "help" });
    expect(parseArgs(["--help", "--prompt", "hi"])).toEqual({ kind: "help" });
  });
});

describe("formatHelp", () => {
  it("mentions the slash commands and --config", () => {
    const help = formatHelp();
    expect(help).toMatch(/--config/);
    expect(help).toMatch(/\/exit/);
    expect(help).toMatch(/\/clear/);
    expect(help).toMatch(/\/tools/);
    expect(help).toMatch(/\/help/);
  });

  it("mentions --prompt and -p", () => {
    const help = formatHelp();
    expect(help).toMatch(/--prompt/);
    expect(help).toMatch(/-p/);
  });
});

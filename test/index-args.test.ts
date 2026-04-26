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
});

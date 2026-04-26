import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export function withTempConfig(contents: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "skadi-cfg-"));
  const path = join(dir, "config.yaml");
  writeFileSync(path, contents, "utf8");
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

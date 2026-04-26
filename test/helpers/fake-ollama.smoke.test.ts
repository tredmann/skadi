import { describe, it, expect } from "vitest";
import { FakeOllama } from "./fake-ollama.js";

describe("FakeOllama", () => {
  it("returns queued non-stream responses in order", async () => {
    const f = new FakeOllama();
    f.enqueueNonStream({ role: "assistant", content: "hi" });
    f.enqueueNonStream({ role: "assistant", content: "bye" });
    const a = await (f.chat({ stream: false, messages: [] }) as Promise<{ message: { content: string } }>);
    const b = await (f.chat({ stream: false, messages: [] }) as Promise<{ message: { content: string } }>);
    expect(a.message.content).toBe("hi");
    expect(b.message.content).toBe("bye");
    expect(f.calls).toHaveLength(2);
  });

  it("yields queued stream chunks", async () => {
    const f = new FakeOllama();
    f.enqueueStream([
      { message: { content: "hel" } },
      { message: { content: "lo" }, done: true },
    ]);
    const out: string[] = [];
    for await (const c of f.chat({ stream: true, messages: [] }) as AsyncIterable<{ message: { content: string } }>) {
      out.push(c.message.content);
    }
    expect(out.join("")).toBe("hello");
  });
});

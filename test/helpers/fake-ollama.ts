export type FakeMessage = {
  role: "assistant";
  content: string;
  tool_calls?: Array<{
    function: { name: string; arguments: Record<string, unknown> };
  }>;
};

export type FakeNonStreamResponse = { message: FakeMessage };
export type FakeStreamChunk = { message: { content: string }; done?: boolean };

export type FakeChatCall = {
  stream: boolean;
  messages: unknown[];
  tools?: unknown[];
  options?: unknown;
};

export class FakeOllama {
  readonly calls: FakeChatCall[] = [];
  private nonStreamQueue: FakeNonStreamResponse[] = [];
  private streamQueue: FakeStreamChunk[][] = [];

  enqueueNonStream(msg: FakeMessage): void {
    this.nonStreamQueue.push({ message: msg });
  }

  enqueueStream(chunks: FakeStreamChunk[]): void {
    this.streamQueue.push(chunks);
  }

  // Matches the subset of the ollama JS client we use.
  chat(opts: { stream: boolean; messages: unknown[]; tools?: unknown[]; options?: unknown }):
    | Promise<FakeNonStreamResponse>
    | AsyncIterable<FakeStreamChunk> {
    this.calls.push({
      stream: opts.stream,
      messages: structuredClone(opts.messages),
      tools: opts.tools ? structuredClone(opts.tools) : undefined,
      options: opts.options ? structuredClone(opts.options) : undefined,
    });

    if (opts.stream) {
      const chunks = this.streamQueue.shift();
      if (!chunks) throw new Error("FakeOllama: stream queue empty");
      return (async function* () {
        for (const c of chunks) yield c;
      })();
    }

    const r = this.nonStreamQueue.shift();
    if (!r) throw new Error("FakeOllama: non-stream queue empty");
    return Promise.resolve(r);
  }
}

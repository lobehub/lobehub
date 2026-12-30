/** A runtime protocol stream (`event:` + `data:` per chunk), as `runtime.chat` returns it. */
export const protocolStream = (events: Array<{ data: unknown; type: string }>) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const { data, type } of events) {
        controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
      }
      controller.close();
    },
  });

/** The JSON payloads of an OpenAI-style `data:` stream, `[DONE]` kept as a string. */
export const readDataEvents = async (stream: ReadableStream<Uint8Array>) => {
  const text = await new Response(stream).text();
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => block.slice(6))
    .map((payload) => (payload === '[DONE]' ? payload : JSON.parse(payload)));
};

export const SAMPLE_TURN = [
  { data: 'Let me check. ', type: 'reasoning' },
  { data: 'sig-1', type: 'reasoning_signature' },
  { data: 'Checking the weather', type: 'text' },
  {
    data: [{ function: { arguments: '{"city":', name: 'get_weather' }, id: 'call_a', index: 3 }],
    type: 'tool_calls',
  },
  { data: [{ function: { arguments: '"Paris"}' }, index: 3 }], type: 'tool_calls' },
  {
    data: {
      inputCachedTokens: 4,
      inputCacheMissTokens: 6,
      outputReasoningTokens: 2,
      totalInputTokens: 10,
      totalOutputTokens: 5,
      totalTokens: 15,
    },
    type: 'usage',
  },
  { data: 'tool_calls', type: 'stop' },
];

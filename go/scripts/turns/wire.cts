/** Writes a scripted answer the way each provider streams it. */

type Any = any;

interface Reply {
  /** Ends the stream with an error after what was said so far. */
  cut?: { message: string; type: string };
  /** The provider stops because it may not write more. */
  full?: boolean;
  /** The provider refuses with this status and body. */
  refuse?: { body: Any; status: number };
  text?: string;
  thinking?: string;
  tools?: { args: string; id: string; name: string }[];
  usage: { cached?: number; input: number; output: number; written?: number };
}

const stream = (events: Any[], named: boolean, end = '') =>
  new Response(
    events.map((e) => `${named ? `event: ${e.type}\n` : ''}data: ${JSON.stringify(e)}\n\n`).join('') + end,
    { headers: { 'content-type': 'text/event-stream' } },
  );

/** Two pieces, so that joining them is part of the test. */
const halves = (text: string) => {
  const at = Math.ceil([...text].length / 2);
  return [[...text].slice(0, at).join(''), [...text].slice(at).join('')].filter(Boolean);
};

const anthropic = (r: Reply, id: string, model: string) => {
  const events: Any[] = [
    {
      message: {
        content: [], id, model, role: 'assistant', type: 'message',
        usage: { cache_creation_input_tokens: r.usage.written ?? 0, cache_read_input_tokens: r.usage.cached ?? 0, input_tokens: r.usage.input, output_tokens: 1 },
      },
      type: 'message_start',
    },
  ];
  let index = 0;
  const block = (content_block: Any, deltas: Any[]) => {
    events.push({ content_block, index, type: 'content_block_start' });
    for (const delta of deltas) events.push({ delta, index, type: 'content_block_delta' });
    events.push({ index, type: 'content_block_stop' });
    index += 1;
  };
  if (r.thinking)
    block({ thinking: '', type: 'thinking' }, [
      ...halves(r.thinking).map((thinking) => ({ thinking, type: 'thinking_delta' })),
      { signature: Buffer.from(`signed ${id}`).toString('base64'), type: 'signature_delta' },
    ]);
  if (r.text) block({ text: '', type: 'text' }, halves(r.text).map((text) => ({ text, type: 'text_delta' })));
  for (const tool of r.tools ?? [])
    block({ id: tool.id, input: {}, name: tool.name, type: 'tool_use' }, halves(tool.args).map((partial_json) => ({ partial_json, type: 'input_json_delta' })));
  if (r.cut) return stream([...events, { error: r.cut, type: 'error' }], true);
  events.push(
    { delta: { stop_reason: r.full ? 'max_tokens' : r.tools?.length ? 'tool_use' : 'end_turn' }, type: 'message_delta', usage: { output_tokens: r.usage.output } },
    { type: 'message_stop' },
  );
  return stream(events, true);
};

const chat = (r: Reply, id: string, model: string) => {
  const chunk = (delta: Any, finish_reason: Any = null) => ({ choices: [{ delta, finish_reason, index: 0 }], created: 1, id, model, object: 'chat.completion.chunk' });
  const events: Any[] = [chunk({ content: '', role: 'assistant' })];
  for (const reasoning_content of halves(r.thinking ?? '')) events.push(chunk({ reasoning_content }));
  for (const content of halves(r.text ?? '')) events.push(chunk({ content }));
  (r.tools ?? []).forEach((tool, index) => {
    const [first = '', ...rest] = halves(tool.args);
    events.push(chunk({ tool_calls: [{ function: { arguments: first, name: tool.name }, id: tool.id, index, type: 'function' }] }));
    for (const part of rest) events.push(chunk({ tool_calls: [{ function: { arguments: part }, index }] }));
  });
  if (r.cut) return stream([...events, { error: r.cut }], false);
  events.push(chunk({}, r.full ? 'length' : r.tools?.length ? 'tool_calls' : 'stop'), {
    choices: [], created: 1, id, model, object: 'chat.completion.chunk',
    usage: {
      completion_tokens: r.usage.output, prompt_tokens: r.usage.input, total_tokens: r.usage.input + r.usage.output,
      ...(r.usage.cached && { prompt_tokens_details: { cached_tokens: r.usage.cached } }),
    },
  });
  return stream(events, false, 'data: [DONE]\n\n');
};

const responses = (r: Reply, id: string, model: string) => {
  const base = { created_at: 1, id, model, object: 'response', output: [] as Any[], status: 'in_progress' };
  const events: Any[] = [{ response: base, type: 'response.created' }];
  const output: Any[] = [];
  const item = (added: Any, deltas: Any[], done: Any) => {
    const output_index = output.length;
    events.push({ item: added, output_index, type: 'response.output_item.added' });
    for (const delta of deltas) events.push({ item_id: added.id, output_index, ...delta });
    events.push({ item: done, output_index, type: 'response.output_item.done' });
    output.push(done);
  };
  if (r.thinking) {
    const own = { id: `rs_${id}`, summary: [] as Any[], type: 'reasoning' };
    item(
      own,
      [
        { part: { text: '', type: 'summary_text' }, summary_index: 0, type: 'response.reasoning_summary_part.added' },
        ...halves(r.thinking).map((delta) => ({ delta, summary_index: 0, type: 'response.reasoning_summary_text.delta' })),
      ],
      { ...own, encrypted_content: Buffer.from(`sealed ${id}`).toString('base64'), summary: [{ text: r.thinking, type: 'summary_text' }] },
    );
  }
  if (r.text) {
    const own = { content: [] as Any[], id: `msg_${id}`, role: 'assistant', status: 'in_progress', type: 'message' };
    item(
      own,
      halves(r.text).map((delta) => ({ content_index: 0, delta, type: 'response.output_text.delta' })),
      { ...own, content: [{ annotations: [], text: r.text, type: 'output_text' }], status: 'completed' },
    );
  }
  for (const tool of r.tools ?? []) {
    const own = { arguments: '', call_id: tool.id, id: `fc_${tool.id}`, name: tool.name, status: 'in_progress', type: 'function_call' };
    item(
      own,
      [
        ...halves(tool.args).map((delta) => ({ delta, type: 'response.function_call_arguments.delta' })),
        { arguments: tool.args, type: 'response.function_call_arguments.done' },
      ],
      { ...own, arguments: tool.args, status: 'completed' },
    );
  }
  if (r.cut) return stream([...events, { code: r.cut.type, message: r.cut.message, type: 'error' }], true);
  events.push({
    response: {
      ...base, output, status: r.full ? 'incomplete' : 'completed', ...(r.full && { incomplete_details: { reason: 'max_output_tokens' } }),
      usage: {
        input_tokens: r.usage.input, input_tokens_details: { cached_tokens: r.usage.cached ?? 0 }, output_tokens: r.usage.output,
        output_tokens_details: { reasoning_tokens: 0 }, total_tokens: r.usage.input + r.usage.output,
      },
    },
    type: r.full ? 'response.incomplete' : 'response.completed',
  });
  return stream(events, true);
};

/** Gemini sends an object, never broken text. */
const parsed = (args: string) => { try { const value = JSON.parse(args); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; } };

const google = (r: Reply, id: string, model: string) => {
  const usageMetadata = {
    candidatesTokenCount: r.usage.output, promptTokenCount: r.usage.input, totalTokenCount: r.usage.input + r.usage.output,
    ...(r.usage.cached && { cachedContentTokenCount: r.usage.cached }),
  };
  const chunk = (parts: Any[], finishReason?: string) => ({
    candidates: [{ content: { parts, role: 'model' }, index: 0, ...(finishReason && { finishReason }) }], modelVersion: model, responseId: id, usageMetadata,
  });
  const events: Any[] = [];
  for (const text of halves(r.thinking ?? '')) events.push(chunk([{ text, thought: true }]));
  for (const text of halves(r.text ?? '')) events.push(chunk([{ text }]));
  if (r.tools?.length)
    events.push(
      chunk(
        r.tools.map((tool, index) => ({
          functionCall: { args: parsed(tool.args), name: tool.name },
          ...(index === 0 && { thoughtSignature: Buffer.from(`signed ${id}`).toString('base64') }),
        })),
      ),
    );
  if (r.cut) return stream([...events, { error: { code: 503, message: r.cut.message, status: 'UNAVAILABLE' } }], false);
  events.push(chunk([{ text: '' }], r.full ? 'MAX_TOKENS' : 'STOP'));
  return stream(events, false);
};

const refusal = ({ body, status }: { body: Any; status: number }) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, status });

/** The response to a request that went to url. */
module.exports.respond = (url: string, reply: Reply, id: string, model: string): Response => {
  if (reply.refuse) return refusal(reply.refuse);
  if (url.includes('/messages')) return anthropic(reply, `msg_${id}`, model);
  if (url.endsWith('/responses')) return responses(reply, `resp_${id}`, model);
  if (url.includes(':streamGenerateContent')) return google(reply, id, model);
  if (url.endsWith('/chat/completions')) return chat(reply, `chatcmpl_${id}`, model);
  throw new TypeError(`no answer for ${url}`);
};

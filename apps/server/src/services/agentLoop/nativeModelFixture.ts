import type { ServerResponse } from 'node:http';

export type Scenario =
  | 'text'
  | 'function'
  | 'untraced'
  | 'hosted'
  | 'mixed'
  | 'eof'
  | 'partialHosted'
  | 'usageOnly'
  | 'length'
  | 'combined'
  | 'search'
  | 'searchFunction';
export function reply(
  res: ServerResponse,
  provider: string,
  scenario: Scenario,
  call?: { name: string; ordinal: number },
) {
  const args = JSON.stringify({ n: call?.ordinal ?? 1 });
  const name = call?.name ?? 'lookup';
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const frame = (type: string, data: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ ...data, type }) + '\n\n');
  const search = ['search', 'searchFunction'].includes(scenario);
  const text = ['text', 'search'].includes(scenario);
  const local = [
    'function',
    'untraced',
    'mixed',
    'eof',
    'usageOnly',
    'length',
    'searchFunction',
  ].includes(scenario);
  const remote = search || ['hosted', 'mixed', 'partialHosted'].includes(scenario);
  const eof = ['eof', 'partialHosted'].includes(scenario);
  if (provider === 'chat') {
    const send = (payload: object) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'test',
            object: 'chat.completion.chunk',
            model: 'gpt-4o-mini',
            created: 1,
            ...payload,
          }) +
          '\n\n',
      );
    const reason = scenario === 'length' ? 'length' : scenario === 'combined' ? 'tool_calls' : null;
    const tool = { index: 0, id: 'call', type: 'function', function: { name, arguments: args } };
    send({
      choices: [
        { index: 0, delta: { role: 'assistant', tool_calls: [tool] }, finish_reason: reason },
      ],
    });
    if (scenario === 'function')
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    if (scenario !== 'eof')
      send({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } });
    res.write('data: [DONE]\n\n');
  } else if (provider === 'anthropic') {
    frame('message_start', {
      message: {
        id: 'private_message',
        model: 'claude-sonnet-4',
        role: 'assistant',
        type: 'message',
        content: [],
        usage: { input_tokens: 7, output_tokens: 0 },
      },
    });
    const block = (index: number, type: string) => {
      const id = 'use_' + (call?.ordinal ?? index);
      frame('content_block_start', {
        index,
        content_block: { id, name: search && !index ? 'web_search' : name, type, input: {} },
      });
      frame('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: args },
      });
      frame('content_block_stop', { index });
    };
    if (remote) block(0, 'server_tool_use');
    if (text) {
      const index = remote ? 1 : 0;
      frame('content_block_start', { index, content_block: { type: 'text', text: '' } });
      frame('content_block_delta', { index, delta: { type: 'text_delta', text: 'done' } });
      frame('content_block_stop', { index });
    }
    if (local) block(remote ? 1 : 0, 'tool_use');
    if (!eof) {
      frame('message_delta', {
        delta: { stop_reason: text ? 'end_turn' : 'tool_use', stop_sequence: null },
        usage: { output_tokens: 3 },
      });
      if (scenario !== 'usageOnly') frame('message_stop', {});
    }
  } else {
    const response = { id: 'private_response_handle', object: 'response', model: 'gpt-5' };
    frame('response.created', { response: { ...response, status: 'in_progress' } });
    const output: object[] = [];
    const item = (data: object) => {
      frame('response.output_item.added', { output_index: output.length, item: data });
      frame('response.output_item.done', { output_index: output.length, item: data });
      output.push(data);
    };
    if (remote) item({ id: 'web_tool', type: 'web_search_call', status: 'completed' });
    if (text) {
      const start = {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        status: 'in_progress',
        content: [],
      };
      const output_index = output.length;
      frame('response.output_item.added', { output_index, item: start });
      frame('response.output_text.delta', {
        output_index,
        content_index: 0,
        item_id: start.id,
        delta: 'done',
      });
      const end = {
        ...start,
        status: 'completed',
        content: [{ type: 'output_text', text: 'done', annotations: [] }],
      };
      frame('response.output_item.done', { output_index, item: end });
      output.push(end);
    }
    if (local)
      item({
        id: 'fc_' + (call?.ordinal ?? 'lookup'),
        type: 'function_call',
        call_id: 'use_' + (call?.ordinal ?? 0),
        name,
        arguments: args,
        status: 'completed',
      });
    if (!eof)
      frame('response.completed', {
        response: {
          ...response,
          output,
          status: 'completed',
          usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
        },
      });
  }
  res.end();
}

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { WebSocketServer } from 'ws';

/** One answer of a model. */
export interface Reply {
  calls?: { args: unknown; id: string; name: string }[];
  /** Breaks the connection after this many events. */
  cut?: number;
  /** Holds the rest of the answer back, after its first event. */
  hold?: Promise<unknown>;
  /** What else happens while the model answers. */
  meanwhile?: () => Promise<unknown>;
  /** Declines in the field that OpenAI has for it. */
  refusal?: string;
  /** Refuses the request with this status and the text as its message. */
  status?: number;
  text?: string;
  /** What the model thinks first, one block for each. */
  thoughts?: string[];
  /** How long an answer in the format of Anthropic says it is. */
  tokens?: number;
}

export interface Captured {
  /** The features of Anthropic that the request turns on. */
  beta?: string;
  body: string;
  path: string;
}

const usage = { completion_tokens: 5, prompt_tokens: 10, total_tokens: 15 };

const chat = ({ calls, refusal, text }: Reply) => {
  const chunk = (delta: unknown, finish: string | null = null) => ({
    choices: [{ delta, finish_reason: finish, index: 0 }],
    created: 1,
    id: 'chatcmpl-1',
    model: 'served',
    object: 'chat.completion.chunk',
  });
  const items: unknown[] = [
    chunk({ content: text ?? '', role: 'assistant', ...(refusal && { refusal }) }),
  ];
  for (const [index, { args, id, name }] of (calls ?? []).entries())
    items.push(
      chunk({
        tool_calls: [
          { function: { arguments: JSON.stringify(args), name }, id, index, type: 'function' },
        ],
      }),
    );
  items.push(
    chunk({}, calls ? 'tool_calls' : 'stop'),
    { ...chunk({}), choices: [], usage },
    '[DONE]',
  );
  return items.map((item) => ['', item] as const);
};

const responses = ({ calls, refusal, text }: Reply) => {
  const said = refusal
    ? { refusal, type: 'refusal' }
    : { annotations: [], text, type: 'output_text' };
  const output = [
    ...(text || refusal
      ? [
          {
            content: [said],
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            type: 'message',
          },
        ]
      : []),
    ...(calls ?? []).map(({ args, id, name }) => ({
      arguments: JSON.stringify(args),
      call_id: id,
      id: `fc_${id}`,
      name,
      status: 'completed',
      type: 'function_call',
    })),
  ];
  const response = { created_at: 1, id: 'resp_1', model: 'served', object: 'response', output };
  const events: Record<string, unknown>[] = [
    { response: { ...response, output: [], status: 'in_progress' }, type: 'response.created' },
  ];
  for (const [index, item] of output.entries()) {
    const at = { item_id: item.id, output_index: index };
    if (item.type === 'message')
      events.push(
        {
          item: { ...item, content: [], status: 'in_progress' },
          output_index: index,
          type: 'response.output_item.added',
        },
        {
          ...at,
          content_index: 0,
          part: { ...said, [refusal ? 'refusal' : 'text']: '' },
          type: 'response.content_part.added',
        },
        {
          ...at,
          content_index: 0,
          delta: refusal ?? text,
          type: `response.${said.type}.delta`,
        },
      );
    else
      events.push(
        {
          item: { ...item, arguments: '', status: 'in_progress' },
          output_index: index,
          type: 'response.output_item.added',
        },
        {
          ...at,
          delta: (item as { arguments: string }).arguments,
          type: 'response.function_call_arguments.delta',
        },
      );
    events.push({ item, output_index: index, type: 'response.output_item.done' });
  }
  events.push({
    response: {
      ...response,
      status: 'completed',
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    },
    type: 'response.completed',
  });
  return events.map((event) => [event.type as string, event] as const);
};

const claude = ({ calls, text, thoughts, tokens }: Reply) => {
  const events: Record<string, unknown>[] = [
    {
      message: {
        content: [],
        id: 'msg_1',
        model: 'served',
        role: 'assistant',
        stop_reason: null,
        stop_sequence: null,
        type: 'message',
        usage: { input_tokens: 10, output_tokens: 1 },
      },
      type: 'message_start',
    },
  ];
  const blocks = [
    ...(thoughts ?? []).map(
      (thinking) =>
        [
          { signature: '', thinking: '', type: 'thinking' },
          { thinking, type: 'thinking_delta' },
          { signature: `signed ${thinking}`, type: 'signature_delta' },
        ] as const,
    ),
    ...(text
      ? [
          [
            { text: '', type: 'text' },
            { text, type: 'text_delta' },
          ] as const,
        ]
      : []),
    ...(calls ?? []).map(
      ({ args, id, name }) =>
        [
          { id, input: {}, name, type: 'tool_use' },
          { partial_json: JSON.stringify(args), type: 'input_json_delta' },
        ] as const,
    ),
  ];
  for (const [index, [block, ...deltas]] of blocks.entries())
    events.push(
      { content_block: block, index, type: 'content_block_start' },
      ...deltas.map((delta) => ({ delta, index, type: 'content_block_delta' })),
      { index, type: 'content_block_stop' },
    );
  events.push(
    {
      delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null },
      type: 'message_delta',
      usage: { output_tokens: tokens ?? 5 },
    },
    { type: 'message_stop' },
  );
  return events.map((event) => [event.type as string, event] as const);
};

const gemini = ({ calls, text, thoughts }: Reply) => {
  const signed = (what: string) => ({
    thoughtSignature: Buffer.from(`signed ${what}`).toString('base64'),
  });
  const chunk = (parts: unknown[], end: Record<string, unknown> = {}) => ({
    candidates: [{ content: { parts, role: 'model' }, index: 0, ...end }],
    modelVersion: 'served',
    usageMetadata: { candidatesTokenCount: 5, promptTokenCount: 10, totalTokenCount: 15 },
  });
  return [
    ...(thoughts ?? []).map((thought) =>
      chunk([{ text: thought, thought: true, ...signed(thought) }]),
    ),
    ...(text ? [chunk([{ text }])] : []),
    chunk(
      // The vendor signs the first call of an answer.
      (calls ?? []).map(({ args, id, name }, index) => ({
        functionCall: { args, name },
        ...(index === 0 && signed(id)),
      })),
      { finishReason: 'STOP' },
    ),
  ].map((item) => ['', item] as const);
};

const formatOf = (path: string) => {
  if (path.includes('/chat/completions')) return chat;
  if (path.includes('/responses')) return responses;
  if (path.includes('/messages')) return claude;
  if (path.includes(':streamGenerateContent')) return gemini;
};

export const bodyOf = async (request: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts);
};

export const listen = async (
  handle: (request: IncomingMessage, response: ServerResponse) => unknown,
  port = 0,
) => {
  const server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    close: () => {
      server.closeAllConnections();
      server.close();
    },
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
};

/** A command says where it ran. One of them fails, and one says very much. */
const commandAnswer = (deviceId: string, question: string) => {
  if (question.includes('no-such-file')) {
    const stderr = 'cat: no-such-file: No such file or directory';
    return {
      content: `Command failed with exit code 1.\n${stderr}`,
      error: stderr,
      state: { exitCode: 1, output: stderr, stderr, success: false },
      success: false,
    };
  }
  const output = question.includes('seq 1') ? 'one more line\n'.repeat(9000) : `42 on ${deviceId}`;
  return { content: output, state: { exitCode: 0, output, success: true }, success: true };
};

interface DeviceQuestion {
  request: {
    actionId: string;
    deviceId: string;
    dispatchId: string;
    operationId: string;
    toolCallId: string;
    userId: string;
    workspaceId?: string;
  };
  type: string;
}

/** What became of a call, as the gateway of the devices tells the engine. */
type OutcomeOf = (request: DeviceQuestion['request']) => { result: unknown; status: string };

/** The gateway of the devices. */
const deviceAnswer = (path: string, body: string, devices: string[]) => {
  if (path.endsWith('/devices'))
    return {
      devices: devices.map((deviceId) => ({
        channels: [{ channel: 'cli', connectedAt: 0, connectionId: 'connection' }],
        connectedAt: 0,
        deviceId,
        hostname: 'parity',
        platform: 'darwin',
      })),
    };
  if (path.endsWith('/status')) return { deviceCount: devices.length, online: devices.length > 0 };
  if (path.endsWith('/system-info'))
    return {
      success: devices.length > 0,
      systemInfo: {
        arch: 'arm64',
        desktopPath: '/home/Desktop',
        documentsPath: '/home/Documents',
        homePath: '/home',
        userDataPath: '/home/data',
        workingDirectory: '/work',
      },
    };
  if (path.endsWith('/tool-call')) return commandAnswer(JSON.parse(body).deviceId, body);
  return { data: {}, success: true };
};

/** The same gateway for the engine, which asks one question per connection. */
const engineAnswer = (
  { request, type }: DeviceQuestion,
  devices: string[],
  outcomeOf?: OutcomeOf,
) => {
  const { deviceId, userId, workspaceId } = request;
  if (type !== 'lookup')
    return {
      result: outcomeOf?.(request) ?? {
        result: commandAnswer(deviceId, JSON.stringify(request)),
        status: 'completed',
      },
    };
  const online = devices.includes(deviceId);
  return { info: { deviceId, online, platform: 'darwin', sessionEpoch: 1, userId, workspaceId } };
};

/**
 * Stands in for every model vendor: keeps what it is sent, and answers from a
 * script. Also serves stored files and the gateway of the devices.
 */
export async function openVendor(port?: number) {
  const requests: Captured[] = [];
  const devices: string[] = [];
  const engineCalls: string[] = [];
  const files = new Map<string, { bytes: Buffer; type: string }>();
  let outcomeOf: OutcomeOf | undefined;
  let script: Reply[] = [];
  let replyTo: ((body: string) => Reply | undefined) | undefined;
  const server = await listen(async (request, response) => {
    const path = request.url!;
    const file = files.get(path);
    if (file) return response.writeHead(200, { 'content-type': file.type }).end(file.bytes);
    const body = (await bodyOf(request)).toString();
    if (path.startsWith('/api/device/'))
      return response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(deviceAnswer(path, body, devices)));
    const format = formatOf(path);
    if (!format) return response.writeHead(404).end();
    requests.push({ beta: request.headers['anthropic-beta']?.toString(), body, path });
    const reply = replyTo?.(body) ?? script.shift() ?? { text: 'Nothing was planned.' };
    if (reply.status)
      return response
        .writeHead(reply.status, { 'content-type': 'application/json' })
        .end(JSON.stringify({ error: { message: reply.text, type: 'server_error' } }));
    await reply.meanwhile?.();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [index, [event, data]] of format(reply).entries()) {
      if (index === 1) await reply.hold;
      if (index === reply.cut) return response.destroy();
      const text = `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`;
      // On its way before the next, so that an answer that is cut breaks off after this event.
      await new Promise((sent) => void response.write(text, sent));
    }
    response.end();
  }, port);
  const engines = new WebSocketServer({ noServer: true });
  server.server.on('upgrade', (request, socket, head) =>
    engines.handleUpgrade(request, socket, head, (connection) =>
      connection.once('message', (data) => {
        const question: DeviceQuestion = JSON.parse(String(data));
        engineCalls.push(question.type);
        connection.send(JSON.stringify(engineAnswer(question, devices, outcomeOf)));
      }),
    ),
  );
  return {
    ...server,
    /** Answers the calls that the engine itself makes on a device from now on. */
    answerCalls: (answer?: OutcomeOf) => void (outcomeOf = answer),
    devices,
    /** What the engine itself asked the gateway of the devices. */
    engineCalls,
    files,
    /** Forgets earlier requests and answers the next ones in this order, or by what they ask. */
    plan: (replies: Reply[], byRequest?: typeof replyTo) => {
      replyTo = byRequest;
      requests.length = 0;
      engineCalls.length = 0;
      script = [...replies];
    },
    requests,
  };
}

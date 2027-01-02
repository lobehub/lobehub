import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskUserBridge } from '../../askUser/AskUserBridge';
import { AgentStreamPipeline } from '../../spawn/agentStreamPipeline';
import { buildGrokAcpArgs, buildGrokAcpPrompt, GrokAcpSession } from './session';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, spawn: spawnMock };
});

interface RpcMessage {
  error?: Record<string, unknown>;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

interface FakeProcessOptions {
  askQuestions?: unknown[];
  authMethods?: string[];
  autoComplete?: boolean;
  defaultAuthMethodId?: string;
  protocolVersion?: number;
  sendReverseRequests?: boolean;
}

const DEFAULT_ASK_QUESTIONS = [
  {
    multiSelect: null,
    options: [
      { description: '继续当前任务', label: '继续' },
      { description: '先停下来，等待下一步指示', label: '暂停' },
    ],
    question: '要继续吗？',
  },
];

const askUserQuestionParams = (
  toolCallId: string,
  questions: unknown[] = DEFAULT_ASK_QUESTIONS,
) => ({
  sessionId: 'grok-session-1',
  toolCallId,
  mode: 'default',
  questions,
});

const createAcpProcess = ({
  askQuestions,
  autoComplete = true,
  authMethods = ['cached_token', 'xai.api_key'],
  defaultAuthMethodId = 'cached_token',
  protocolVersion = 1,
  sendReverseRequests = false,
}: FakeProcessOptions = {}) => {
  const child = new EventEmitter() as any;
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const requests: RpcMessage[] = [];
  let promptRequest: RpcMessage | undefined;

  const send = (message: Record<string, unknown>, split = false) => {
    const line = `${JSON.stringify(message)}\n`;
    if (!split) {
      stdout.write(line);
      return;
    }
    const middle = Math.floor(line.length / 2);
    stdout.write(line.slice(0, middle));
    stdout.write(line.slice(middle));
  };

  const completePrompt = (stopReason = 'end_turn') => {
    if (!promptRequest) throw new Error('No prompt request available');
    send({
      id: promptRequest.id,
      jsonrpc: '2.0',
      result: {
        _meta: {
          modelId: 'grok-build',
          usage: { cachedReadTokens: 2, inputTokens: 8, outputTokens: 4, totalTokens: 12 },
        },
        stopReason,
      },
    });
  };

  child.pid = 987_654;
  child.killed = false;
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn(() => {
    child.killed = true;
    return true;
  });
  child.stdin = {
    on: vi.fn(),
    once: vi.fn(),
    write: vi.fn((chunk: string) => {
      const message = JSON.parse(chunk.trim()) as RpcMessage;
      requests.push(message);

      queueMicrotask(() => {
        switch (message.method) {
          case 'initialize': {
            send(
              {
                id: message.id,
                jsonrpc: '2.0',
                result: {
                  _meta: { defaultAuthMethodId },
                  agentCapabilities: { loadSession: true },
                  authMethods: authMethods.map((id) => ({ id })),
                  protocolVersion,
                },
              },
              true,
            );
            return;
          }
          case 'authenticate': {
            send({ id: message.id, jsonrpc: '2.0', result: {} });
            return;
          }
          case 'session/new': {
            send({ id: message.id, jsonrpc: '2.0', result: { sessionId: 'grok-session-1' } });
            return;
          }
          case 'session/load': {
            // ACP load responses do not repeat the caller-provided session id.
            send({ id: message.id, jsonrpc: '2.0', result: {} });
            return;
          }
          case 'session/set_model': {
            send({ id: message.id, jsonrpc: '2.0', result: {} });
            return;
          }
          case 'session/prompt': {
            promptRequest = message;
            stdout.write('not-json\n');
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                _meta: { isReplay: true },
                sessionId: 'grok-session-1',
                update: {
                  content: { text: 'historical', type: 'text' },
                  sessionUpdate: 'agent_message_chunk',
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                _meta: { eventId: 'grok-session-1-1' },
                sessionId: 'grok-session-1',
                update: {
                  content: { text: 'thinking', type: 'text' },
                  sessionUpdate: 'agent_thought_chunk',
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'x.ai/session_notification',
              params: {
                _meta: { eventId: 'grok-session-1-2' },
                sessionId: 'grok-session-1',
                update: {
                  promptId: 'operation-1',
                  sessionUpdate: 'response_completed',
                  stopReason: 'tool_use',
                  usage: { inputTokens: 3, outputTokens: 1 },
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                _meta: { eventId: 'grok-session-1-3' },
                sessionId: 'grok-session-1',
                update: {
                  kind: 'read',
                  rawInput: { path: 'README.md' },
                  sessionUpdate: 'tool_call',
                  status: 'in_progress',
                  title: 'Read',
                  toolCallId: 'call-1',
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                _meta: { eventId: 'grok-session-1-4' },
                sessionId: 'grok-session-1',
                update: {
                  content: [{ text: 'read result', type: 'text' }],
                  sessionUpdate: 'tool_call_update',
                  status: 'completed',
                  toolCallId: 'call-1',
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'grok-session-1',
                update: {
                  content: { text: 'answer', type: 'text' },
                  sessionUpdate: 'agent_message_chunk',
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'x.ai/session_notification',
              params: {
                _meta: { eventId: 'grok-session-1-5' },
                sessionId: 'grok-session-1',
                update: {
                  promptId: 'operation-1',
                  sessionUpdate: 'response_completed',
                  stopReason: 'end_turn',
                  usage: { inputTokens: 6, outputTokens: 3, reasoningTokens: 1 },
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'x.ai/session/prompt_complete',
              params: {
                sessionId: 'grok-session-1',
                promptId: 'operation-1',
                stopReason: 'end_turn',
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'x.ai/session_notification',
              params: {
                _meta: { eventId: 'grok-session-1-6' },
                sessionId: 'grok-session-1',
                update: {
                  promptId: 'operation-1',
                  sessionUpdate: 'turn_completed',
                  stopReason: 'end_turn',
                  usage: { inputTokens: 6, outputTokens: 3, reasoningTokens: 1 },
                },
              },
            });
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'grok-session-1',
                update: { sessionUpdate: 'future_update' },
              },
            });
            if (sendReverseRequests) {
              send({
                id: 'permission-1',
                jsonrpc: '2.0',
                method: 'session/request_permission',
                params: {
                  options: [
                    { kind: 'reject_once', optionId: 'reject' },
                    { kind: 'allow_once', optionId: 'allow' },
                  ],
                  sessionId: 'grok-session-1',
                },
              });
              send({
                id: 'question-1',
                jsonrpc: '2.0',
                method: 'x.ai/ask_user_question',
                params: askUserQuestionParams('question-1', askQuestions),
              });
              send({
                id: 'question-underscore-1',
                jsonrpc: '2.0',
                method: '_x.ai/ask_user_question',
                params: askUserQuestionParams('question-underscore-1', askQuestions),
              });
              send({
                id: 'plan-1',
                jsonrpc: '2.0',
                method: 'x.ai/exit_plan_mode',
                params: { sessionId: 'grok-session-1' },
              });
              send({
                id: 'plan-underscore-1',
                jsonrpc: '2.0',
                method: '_x.ai/exit_plan_mode',
                params: { sessionId: 'grok-session-1' },
              });
            }
            if (autoComplete) completePrompt();
            return;
          }
          case 'session/cancel': {
            completePrompt('cancelled');
          }
        }
      });
      return true;
    }),
  };

  return { child, requests, send };
};

const createSession = (
  overrides: Partial<ConstructorParameters<typeof GrokAcpSession>[0]> = {},
) => {
  const events: any[] = [];
  const statuses: any[] = [];
  const sessionIds: string[] = [];
  const session = new GrokAcpSession({
    args: ['--model', 'grok-build'],
    clientVersion: '1.0.0',
    commandPath: '/usr/bin/grok',
    cwd: '/workspace',
    env: { ...process.env, PATH: '/usr/bin' },
    onEvents: (batch) => {
      events.push(...batch);
    },
    onRawMessage: vi.fn(),
    onRuntimeStatus: (status) => statuses.push(status),
    onSessionId: (sessionId) => sessionIds.push(sessionId),
    onStderr: vi.fn(),
    operationId: 'operation-1',
    prompt: [{ text: 'hello', type: 'text' }],
    sessionId: 'host-session-1',
    ...overrides,
  });
  return { events, session, sessionIds, statuses };
};

afterEach(() => {
  vi.restoreAllMocks();
  spawnMock.mockReset();
});

describe('GrokAcpSession', () => {
  it('runs ACP initialize, auth, new session, prompt, and event mapping', async () => {
    const { child, requests } = createAcpProcess();
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { events, session, sessionIds, statuses } = createSession();

    await session.run();

    expect(spawnMock).toHaveBeenCalledWith(
      '/usr/bin/grok',
      [
        '--no-auto-update',
        'agent',
        '--no-leader',
        '--always-approve',
        '--model',
        'grok-build',
        'stdio',
      ],
      expect.objectContaining({ cwd: '/workspace', stdio: ['pipe', 'pipe', 'pipe'] }),
    );
    expect(requests.map(({ method }) => method)).toEqual([
      'initialize',
      'authenticate',
      'session/new',
      'session/prompt',
    ]);
    expect(requests[0]?.params).toMatchObject({
      clientCapabilities: { fs: {}, terminal: false },
      protocolVersion: 1,
    });
    expect(requests[1]?.params).toEqual({
      _meta: { headless: true },
      methodId: 'cached_token',
    });
    expect(requests[2]?.params).toEqual({
      _meta: { yoloMode: true },
      cwd: '/workspace',
      mcpServers: [],
    });
    expect(requests[3]?.params).toMatchObject({
      prompt: [{ text: 'hello', type: 'text' }],
      sessionId: 'grok-session-1',
    });
    expect(sessionIds).toEqual(['grok-session-1']);
    expect(events.some(({ data }) => data?.content === 'historical')).toBe(false);
    expect(events.some(({ data }) => data?.reasoning === 'thinking')).toBe(true);
    expect(events.find(({ type }) => type === 'tool_result')?.data).toMatchObject({
      content: 'read result',
      toolCallId: 'call-1',
    });
    expect(events.at(-1)).toMatchObject({
      data: { reason: 'complete', transport: 'acp-stdio' },
      type: 'agent_runtime_end',
    });
    expect(statuses.map(({ state }) => state)).toEqual(['starting', 'running', 'idle', 'closed']);
  });

  it('loads resumed sessions, reapplies model and effort, then prompts', async () => {
    const { child, requests } = createAcpProcess();
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { session, sessionIds } = createSession({
      args: ['--model=grok-4.6', '--reasoning-effort', 'high'],
      resumeSessionId: 'existing-session',
    });

    await session.run();

    expect(requests.map(({ method }) => method).includes('session/new')).toBe(false);
    expect(
      requests.map(({ method }) => method).filter((method) => method?.startsWith('session/')),
    ).toEqual(['session/load', 'session/set_model', 'session/prompt']);
    expect(requests.find(({ method }) => method === 'session/load')?.params).toEqual({
      _meta: { noReplay: true },
      cwd: '/workspace',
      mcpServers: [],
      sessionId: 'existing-session',
    });
    expect(requests.find(({ method }) => method === 'session/set_model')?.params).toEqual({
      _meta: { reasoningEffort: 'high' },
      modelId: 'grok-4.6',
      sessionId: 'existing-session',
    });
    expect(requests.find(({ method }) => method === 'session/prompt')?.params).toMatchObject({
      sessionId: 'existing-session',
    });
    expect(sessionIds).toEqual(['existing-session']);
  });

  it('applies an effort-only override while loading a resumed session', async () => {
    const { child, requests } = createAcpProcess();
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { session } = createSession({
      args: ['--effort', 'high'],
      resumeSessionId: 'existing-session',
    });

    await session.run();

    expect(requests.find(({ method }) => method === 'session/load')?.params).toEqual({
      _meta: { noReplay: true, reasoningEffort: 'high' },
      cwd: '/workspace',
      mcpServers: [],
      sessionId: 'existing-session',
    });
    expect(requests.some(({ method }) => method === 'session/set_model')).toBe(false);
  });

  it('falls back to a supported advertised auth method when the default is unsupported', async () => {
    const { child, requests } = createAcpProcess({
      authMethods: ['oidc', 'xai.api_key'],
      defaultAuthMethodId: 'oidc',
    });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { session } = createSession();

    await session.run();

    expect(requests.find(({ method }) => method === 'authenticate')?.params).toEqual({
      _meta: { headless: true },
      methodId: 'xai.api_key',
    });
  });

  it('answers Grok reverse requests with the P1 non-interactive policy', async () => {
    const { child, requests } = createAcpProcess({ sendReverseRequests: true });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { session } = createSession();

    await session.run();

    expect(requests.find(({ id }) => id === 'permission-1')?.result).toEqual({
      outcome: { optionId: 'allow', outcome: 'selected' },
    });
    expect(requests.find(({ id }) => id === 'question-1')?.result).toEqual({
      outcome: 'cancelled',
    });
    expect(requests.find(({ id }) => id === 'question-underscore-1')?.result).toEqual({
      outcome: 'cancelled',
    });
    expect(requests.find(({ id }) => id === 'plan-1')?.result).toEqual({
      outcome: 'approved',
    });
    expect(requests.find(({ id }) => id === 'plan-underscore-1')?.result).toEqual({
      outcome: 'approved',
    });
  });

  it('routes _x.ai/ask_user_question through AskUserBridge and maps answers for Grok', async () => {
    const { child, requests } = createAcpProcess({ sendReverseRequests: true });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const bridge = new AskUserBridge('operation-1', {
      identifier: 'claude-code',
      provider: 'grok-build',
    });
    const { events, session } = createSession({ askUserBridge: bridge });
    const eventIterator = bridge.events()[Symbol.asyncIterator]();
    const run = session.run();

    const first = await eventIterator.next();
    const second = await eventIterator.next();
    const interventions = [first.value, second.value];
    const intervention = (toolCallId: string) =>
      interventions.find((event) => event?.data.toolCallId === toolCallId);
    const accepted = intervention('question-1');
    const cancelled = intervention('question-underscore-1');

    expect(accepted).toMatchObject({
      data: {
        apiName: 'askUserQuestion',
        identifier: 'claude-code',
        interactionKind: 'question',
        provider: 'grok-build',
        toolCallId: 'question-1',
      },
      type: 'agent_intervention_request',
    });
    expect(JSON.parse(accepted!.data.arguments)).toEqual({
      questions: [
        {
          header: '',
          multiSelect: false,
          options: [
            { description: '继续当前任务', id: '继续', label: '继续' },
            { description: '先停下来，等待下一步指示', id: '暂停', label: '暂停' },
          ],
          question: '要继续吗？',
        },
      ],
    });
    expect(cancelled).toMatchObject({
      data: {
        provider: 'grok-build',
        toolCallId: 'question-underscore-1',
      },
      type: 'agent_intervention_request',
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          toolCalling: expect.objectContaining({
            apiName: 'askUserQuestion',
            id: 'question-1',
            identifier: 'claude-code',
          }),
          toolCallId: 'question-1',
        }),
        type: 'tool_start',
      }),
    );

    bridge.resolve('question-1', { result: { '要继续吗？': '继续' } });
    bridge.resolve('question-underscore-1', { cancelled: true, cancelReason: 'user_cancelled' });
    await run;
    await vi.waitFor(() => {
      expect(requests.find(({ id }) => id === 'question-1')?.result).toEqual({
        outcome: 'accepted',
        answers: { '要继续吗？': '继续' },
      });
      expect(requests.find(({ id }) => id === 'question-underscore-1')?.result).toEqual({
        outcome: 'cancelled',
      });
    });
  });

  it('maps multi-select and freeform AskUserBridge answers to Grok answers', async () => {
    const { child, requests } = createAcpProcess({
      askQuestions: [
        {
          multiSelect: true,
          options: [{ label: 'A' }, { label: 'B' }],
          question: 'Pick any',
        },
      ],
      sendReverseRequests: true,
    });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const bridge = new AskUserBridge('operation-1', {
      identifier: 'claude-code',
      provider: 'grok-build',
    });
    const { session } = createSession({ askUserBridge: bridge });
    const eventIterator = bridge.events()[Symbol.asyncIterator]();
    const run = session.run();
    await eventIterator.next();
    await eventIterator.next();

    bridge.resolve('question-1', { result: { 'Pick any': ['A', 'B'] } });
    bridge.resolve('question-underscore-1', {
      result: { __freeform__: 'only the crash path', __supplement__: 'note' },
    });
    await run;
    await vi.waitFor(() => {
      expect(requests.find(({ id }) => id === 'question-1')?.result).toEqual({
        outcome: 'accepted',
        answers: { 'Pick any': 'A, B' },
      });
      expect(requests.find(({ id }) => id === 'question-underscore-1')?.result).toEqual({
        outcome: 'accepted',
        answers: { 'Pick any': 'only the crash path\nnote' },
      });
    });
  });

  it('sends an ACP cancel notification and accepts cancelled completion', async () => {
    const { child, requests } = createAcpProcess({ autoComplete: false });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { events, session } = createSession();
    const run = session.run();
    await vi.waitFor(() => {
      expect(requests.some(({ method }) => method === 'session/prompt')).toBe(true);
    });

    session.interrupt();
    await run;

    const cancel = requests.find(({ method }) => method === 'session/cancel');
    expect(cancel?.id).toBeUndefined();
    expect(cancel?.params).toEqual({
      _meta: { cancelTrigger: 'ctrl_c' },
      sessionId: 'grok-session-1',
    });
    expect(events.at(-1)).toMatchObject({
      data: { reason: 'cancelled' },
      type: 'agent_runtime_end',
    });
  });

  it('does not emit an in-flight ACP event after host close', async () => {
    const { child, requests, send } = createAcpProcess({ autoComplete: false });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const originalPush = AgentStreamPipeline.prototype.push;
    let releaseLateEvent: (() => void) | undefined;
    vi.spyOn(AgentStreamPipeline.prototype, 'push').mockImplementation(function (
      this: AgentStreamPipeline,
      chunk,
    ) {
      if (!String(chunk).includes('late after close')) return originalPush.call(this, chunk);

      return new Promise((resolve) => {
        releaseLateEvent = () =>
          resolve([
            {
              data: { chunkType: 'text', content: 'late after close' },
              operationId: 'operation-1',
              stepIndex: 0,
              timestamp: 1,
              type: 'stream_chunk',
            } satisfies AgentStreamEvent,
          ]);
      });
    });
    const { events, session, statuses } = createSession();
    const run = session.run();
    await vi.waitFor(() => {
      expect(requests.some(({ method }) => method === 'session/prompt')).toBe(true);
    });

    const promptRequest = requests.find(({ method }) => method === 'session/prompt');
    expect(promptRequest?.id).toBeDefined();
    send({ id: promptRequest!.id, result: { stopReason: 'end_turn' } });
    send({
      method: 'session/update',
      params: {
        sessionId: 'grok-session-1',
        update: {
          content: { text: 'late after close', type: 'text' },
          sessionUpdate: 'agent_message_chunk',
        },
      },
    });
    await vi.waitFor(() => expect(releaseLateEvent).toBeTypeOf('function'));

    session.close();
    releaseLateEvent!();
    await run;
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(events.some(({ data }) => data?.content === 'late after close')).toBe(false);
    expect(statuses.at(-1)?.state).toBe('closed');
    expect(statuses.some(({ state }) => state === 'idle')).toBe(false);
  });

  it('rejects unsupported ACP protocol versions', async () => {
    const { child } = createAcpProcess({ protocolVersion: 2 });
    spawnMock.mockReturnValue(child);
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const { session } = createSession();

    await expect(session.run()).rejects.toThrow('Unsupported Grok Build ACP protocol version: 2');
  });
});

describe('Grok ACP input helpers', () => {
  it('keeps Grok agent flags between agent and stdio', () => {
    expect(buildGrokAcpArgs(['--model', 'grok-build'])).toEqual([
      '--no-auto-update',
      'agent',
      '--no-leader',
      '--always-approve',
      '--model',
      'grok-build',
      'stdio',
    ]);
  });

  it('serializes text and image input as ACP content blocks', async () => {
    const prompt = await buildGrokAcpPrompt([
      { text: 'describe', type: 'text' },
      {
        source: { data: 'iVBORw0KGgo=', mediaType: 'image/png', type: 'base64' },
        type: 'image',
      },
    ]);

    expect(prompt).toEqual([
      { text: 'describe', type: 'text' },
      { data: 'iVBORw0KGgo=', mimeType: 'image/png', type: 'image' },
    ]);
  });
});

// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import {
  ModelMessageSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { streamModel } from './modelAdapter';
import { releasePrefix } from './modelInput';
import { type AnchorMode, toolAnchorFeature } from './modelToolChanges';
import type { TurnStore } from './turnStore';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));

type Wire = {
  tools?: { name: string }[];
  messages?: {
    role: string;
    content: { type: string; tool?: { definition: { name: string } } }[];
  }[];
  input?: { type: string; tools?: { name: string }[] }[];
};
const names = (body: Wire) => body.tools?.map((t) => t.name);
let sequence = 0;
afterEach(() => vi.unstubAllEnvs());

function reply(model: string, id: string) {
  const events: string[] = [];
  const frame = (type: string, item: object) =>
    events.push('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...item }) + '\n\n');
  if (model.startsWith('claude')) {
    frame('message_start', {
      message: {
        id: 'message',
        model,
        type: 'message',
        role: 'assistant',
        content: [],
        usage: { input_tokens: 5, output_tokens: 0 },
      },
    });
    frame('content_block_start', {
      index: 0,
      content_block: { id, name: 'lookup', type: 'tool_use', input: {} },
    });
    frame('content_block_delta', {
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"n":1}' },
    });
    frame('content_block_stop', { index: 0 });
    frame('message_delta', {
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 2 },
    });
    frame('message_stop', {});
  } else {
    const response = { id: 'response', model, object: 'response' };
    const item = {
      id: 'fc_' + id,
      call_id: id,
      name: 'lookup',
      arguments: '{"n":1}',
      type: 'function_call',
      status: 'completed',
    };
    frame('response.created', { response: { ...response, status: 'in_progress' } });
    frame('response.output_item.added', { output_index: 0, item });
    frame('response.output_item.done', { output_index: 0, item });
    frame('response.completed', {
      response: {
        ...response,
        output: [item],
        status: 'completed',
        usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 },
      },
    });
  }
  return new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } });
}

function tool(name: string, version = 1n) {
  return create(ToolDefinitionSchema, {
    name,
    version,
    namespace: 'example',
    apiName: name,
    target: 'local',
    executor: 'adapter',
    description: name === 'lookup' ? 'Search authorized records. '.repeat(20) : 'Read a record',
    schemaJson: '{"type":"object","properties":{"n":{"type":"number"}}}',
  });
}

function fixture(mode: AnchorMode, tracePolicy = 'full') {
  const provider = mode === 'tool_addition' ? 'anthropic' : 'openai';
  vi.stubEnv(
    provider === 'anthropic' ? 'ANTHROPIC_ENABLE_INLINE_TOOLS' : 'OPENAI_RESPONSES_TOOL_ANCHORING',
    provider === 'anthropic' ? '1' : mode,
  );
  const model = provider === 'anthropic' ? 'claude-opus-4-8' : 'gpt-5.6-sol';
  const turnId = 'turn-' + ++sequence;
  const input = create(StreamModelRequestSchema, {
    epoch: 1n,
    turnId,
    provider,
    model,
    systemRole: 'rules',
    iterationNo: 1,
    plan: {
      features: [toolAnchorFeature],
      generation: 1n,
      versions: { instructions: 1n },
      route: {
        model,
        provider,
        capabilities: ['text', 'tools'],
        authorizationRef: 'grant',
        routeRef: turnId,
      },
      tools: [tool('lookup')],
      tracePolicy,
    },
    messages: [{ id: 'u', role: 'user', content: 'question' }],
  });
  const plan = input.plan!;
  const store = {
    dispatch: async () => ({
      agentId: 'agent',
      topicId: 'topic',
      userId: 'user',
      operationId: turnId,
      plan,
    }),
  } as unknown as TurnStore;
  let attempt = 0;
  async function send(error?: string) {
    const requests: Wire[] = [];
    let beta = '';
    const id = 'use_' + ++attempt;
    const capture = async (_: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      beta = new Headers(init?.headers).get('anthropic-beta') ?? '';
      if (error)
        return Response.json(
          {
            error: { message: error, type: 'invalid_request_error', code: 'unsupported_parameter' },
          },
          { status: 400 },
        );
      return reply(model, id);
    };
    input.attemptId = 'attempt-' + attempt;
    input.planDigest = 'digest-' + attempt;
    input.requestKey = 'request-' + attempt;
    const settings = {
      baseURL: 'http://127.0.0.1:1',
      apiKey: 'local-only',
      ...(provider === 'anthropic' && {
        defaultHeaders: { 'anthropic-beta': 'inline-tools-2026-09-15' },
      }),
      fetch: capture as typeof fetch,
      maxRetries: 0,
    };
    vi.mocked(initModelRuntimeFromDB).mockResolvedValueOnce(
      ModelRuntime.initializeWithProvider(provider, settings),
    );
    vi.mocked(resolveProviderResponseApiMode).mockResolvedValueOnce(
      provider === 'anthropic' ? undefined : 'responses',
    );
    const frames = await Array.fromAsync(
      streamModel({} as LobeChatDatabase, store, input, new AbortController().signal),
    );
    const final = frames.at(-1)!;
    expect(requests.length).toBe(1);
    if (!error) {
      expect(final.evidence?.disposition).toBe('sent');
      expect(final.toolCalls[0]?.id).toBe(id);
      input.messages = [
        ...input.messages,
        create(ModelMessageSchema, {
          id: input.attemptId,
          role: 'assistant',
          provider,
          routeRef: plan.route?.routeRef,
          toolCalls: final.toolCalls,
        }),
        create(ModelMessageSchema, {
          id: 'result-' + id,
          parentId: input.attemptId,
          role: 'tool',
          content: '{"success":true}',
          toolCallId: id,
          name: 'lookup',
        }),
      ];
      input.iterationNo++;
    }
    return {
      body: requests[0],
      beta,
      final,
      report: JSON.parse(final.evidence!.mappingJson).nativePolicy.tools,
    };
  }
  return { input, plan, send, close: () => releasePrefix(input) };
}

it('keeps added tool definitions in catalog order across multiple digest batches', async () => {
  const f = fixture('additional_tools');
  try {
    await f.send();
    const additions = Array.from({ length: 12 }, (_, i) => 'read_' + (12 - i));
    f.plan.tools = [tool('lookup', 2n), ...additions.map((name) => tool(name))];
    const { body, report } = await f.send();
    expect(report).toMatchObject({ mode: 'additional_tools', additions: 1 });
    const delta = body.input!.filter((entry) => entry.type === 'additional_tools');
    expect(delta.map((item) => item.tools?.map((entry) => entry.name))).toEqual([additions]);
  } finally {
    f.close();
  }
});

describe.each(['additional_tools', 'tool_search', 'tool_addition'] as const)(
  'negotiated %s',
  (mode) => {
    it.each(['off', 'full'])(
      'declares exactly the active set and retains the anchor with trace %s',
      async (trace) => {
        const f = fixture(mode, trace);
        try {
          const initial = await f.send();
          expect(names(initial.body)).toEqual(['lookup']);
          f.plan.tools = [tool('lookup', 2n), tool('read')];
          for (const step of [2, 3]) {
            const { body, beta, report } = await f.send();
            expect(report).toMatchObject({ mode, additions: 1 });
            expect(names(body)).toEqual(['lookup']);
            if (mode === 'tool_addition') {
              expect(beta).toContain('inline-tools-2026-09-15');
              const additions = body.messages!.flatMap((m) =>
                Array.isArray(m.content) ? m.content.filter((b) => b.type === 'tool_addition') : [],
              );
              expect(additions.map((b) => b.tool?.definition.name)).toEqual(['read']);
            } else {
              const delta = body.input!.filter(
                (item) => item.type === (mode === 'tool_search' ? 'tool_search_output' : mode),
              );
              expect(delta.map((d) => d.tools?.map((t) => t.name))).toEqual([['read']]);
              expect(
                body.input!.findIndex((item) => item.type === 'function_call_output'),
              ).toBeLessThan(body.input!.indexOf(delta[0]));
            }
            expect(f.input.iterationNo).toBe(step + 1);
          }
          f.plan.tools[1] = { ...tool('read', 3n), description: 'replacement' };
          const replaced = await f.send();
          expect(replaced.report).toMatchObject({ mode: 'full', reason: 'catalog_changed' });
          expect(names(replaced.body)).toEqual(['lookup', 'read']);
          expect(JSON.stringify(replaced.body)).not.toContain('Read a record');
          f.plan.tools = [tool('lookup', 4n)];
          expect(names((await f.send()).body)).toEqual(['lookup']);
        } finally {
          f.close();
        }
      },
    );

    it('classifies an explicit rejection and disables that route', async () => {
      const f = fixture(mode);
      try {
        await f.send();
        f.plan.tools.push(tool('read'));
        const rejected = await f.send('Unsupported parameter: ' + mode);
        expect(rejected.final.evidence).toMatchObject({
          disposition: 'rejected',
          errorClass: 'unsupported_tool_delta',
        });
        const retry = await f.send();
        expect(retry.report).toMatchObject({ mode: 'full', reason: 'disabled' });
        expect(names(retry.body)).toEqual(['lookup', 'read']);
      } finally {
        f.close();
      }
    });
  },
);

it.each([
  'missing',
  'compacted',
  'changed',
  'scope',
  'pending',
  'instructions',
  'cold',
  'unsupported',
] as const)('folds after %s', async (reason) => {
  const f = fixture('additional_tools');
  try {
    await f.send();
    f.plan.tools.push(tool('read'));
    if (reason === 'missing') f.input.messages = f.input.messages.slice(0, -1);
    if (reason === 'compacted') f.input.messages.at(-1)!.version = 'excerpt';
    if (reason === 'changed') f.input.messages[0] = { ...f.input.messages[0], content: 'revision' };
    if (reason === 'scope') f.plan.route!.authorizationRef = 'replacement';
    if (reason === 'pending')
      f.input.messages.at(-1)!.content = '{"status":"pending_approval","executed":false}';
    if (reason === 'instructions') f.input.systemRole = 'new identity';
    if (reason === 'cold') f.close();
    if (reason === 'unsupported') vi.stubEnv('OPENAI_RESPONSES_TOOL_ANCHORING', '0');
    const { body } = await f.send();
    expect(names(body)).toEqual(['lookup', 'read']);
    expect(body.input!.some((item) => item.type === 'additional_tools')).toBe(false);
  } finally {
    f.close();
  }
});

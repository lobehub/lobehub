// @vitest-environment node
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';

import { create } from '@bufbuild/protobuf';
import { ModelRuntime } from '@lobechat/model-runtime';
import { describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { StreamModelRequestSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import {
  initModelRuntimeFromDB,
  resolveProviderResponseApiMode,
} from '@/server/modules/ModelRuntime';

import { finalizeAttempt } from './attempts';
import { streamModel } from './modelAdapter';
import { releasePrefix } from './modelInput';
import type { TurnStore } from './turnStore';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));

const db = {} as LobeChatDatabase;
type Scenario = 'function' | 'untraced' | 'hosted' | 'mixed' | 'eof' | 'partialHosted';
function reply(res: ServerResponse, provider: string, scenario: Scenario) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const frame = (type: string, data: object) =>
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({ ...data, type }) + '\n\n');
  const local = ['function', 'untraced', 'mixed', 'eof'].includes(scenario);
  const remote = ['hosted', 'mixed', 'partialHosted'].includes(scenario);
  const eof = ['eof', 'partialHosted'].includes(scenario);
  if (provider === 'anthropic') {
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
      frame('content_block_start', {
        index,
        content_block: { id: 'use_' + index, name: 'lookup', type, input: {} },
      });
      frame('content_block_delta', {
        index,
        delta: { type: 'input_json_delta', partial_json: '{"n":1}' },
      });
      frame('content_block_stop', { index });
    };
    if (remote) block(0, 'server_tool_use');
    if (local) block(remote ? 1 : 0, 'tool_use');
    if (!eof) {
      frame('message_delta', {
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 3 },
      });
      frame('message_stop', {});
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
    if (local)
      item({
        id: 'fc_lookup',
        type: 'function_call',
        call_id: 'use_0',
        name: 'lookup',
        arguments: '{"n":1}',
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

describe.each(['anthropic', 'openai'])('native %s action boundary', (provider) => {
  it.each(['function', 'untraced', 'hosted', 'mixed', 'eof', 'partialHosted'] as const)(
    'handles %s exactly once',
    async (scenario) => {
      const requests: Record<string, unknown>[] = [];
      const server = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        requests.push(JSON.parse(body));
        reply(res, provider, scenario);
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('local socket unavailable');
      const model = provider === 'anthropic' ? 'claude-sonnet-4' : 'gpt-5';
      const input = create(StreamModelRequestSchema, {
        attemptId: 'attempt-fixture',
        epoch: 1n,
        requestKey: 'request',
        turnId: provider + '-' + scenario,
        provider,
        model,
        planDigest: 'source',
        runNo: 1,
        messages: [{ role: 'user', content: 'test' }],
        plan: {
          route: { model, provider, capabilities: ['text', 'tools'] },
          tools: [
            {
              name: 'lookup',
              version: 1n,
              schemaJson: '{"type":"object","properties":{"n":{"type":"number"}}}',
            },
          ],
          tracePolicy: scenario === 'mixed' || scenario === 'untraced' ? 'off' : 'full',
        },
      });
      const store = {
        dispatch: async () => ({
          agentId: 'agent',
          userId: 'user',
          topicId: 'topic',
          operationId: input.turnId,
          plan: input.plan,
        }),
      } as unknown as TurnStore;
      vi.mocked(initModelRuntimeFromDB).mockResolvedValueOnce(
        ModelRuntime.initializeWithProvider(provider, {
          apiKey: 'local-only',
          baseURL: 'http://127.0.0.1:' + address.port,
          maxRetries: 0,
        }),
      );
      vi.mocked(resolveProviderResponseApiMode).mockResolvedValueOnce(
        provider === 'openai' ? 'responses' : undefined,
      );
      try {
        const frames = await Array.fromAsync(
          streamModel(db, store, input, new AbortController().signal),
        );
        const final = frames.at(-1)!;
        expect(requests.length).toBe(1);
        if (provider === 'openai') {
          expect(requests[0].store).toBe(false);
          expect(requests[0]).not.toHaveProperty('previous_response_id');
        }
        expect(final.complete).toBe(true);
        expect(final.responseId).toBe('');
        expect(final.evidence?.mappingJson).not.toContain('private_response_handle');
        if (scenario === 'function' || scenario === 'untraced') {
          expect(final.evidence).toMatchObject({
            digest: input.planDigest,
            disposition: 'sent',
            errorClass: '',
          });
          if (scenario === 'untraced') expect(final.evidence?.requestJson).toBe('');
          expect(final.finishReason).toBe('tool_calls');
          expect(final.toolCalls).toMatchObject([{ name: 'lookup', argumentsJson: '{"n":1}' }]);
          expect(vi.mocked(finalizeAttempt).mock.calls.at(-1)?.[2]).toBe('completed');
        } else {
          expect(frames.every((f) => f.toolCalls.length === 0)).toBe(true);
          expect(final.finishReason).toBe('error');
          expect(final.evidence?.disposition).toBe('unknown');
          if (scenario !== 'eof')
            expect(final.evidence?.errorClass).toBe('provider_action_unverified');
          expect(vi.mocked(finalizeAttempt).mock.calls.at(-1)?.[2]).toBe('unknown');
        }
      } finally {
        releasePrefix(input);
        server.closeAllConnections();
        server.close();
      }
    },
  );
});

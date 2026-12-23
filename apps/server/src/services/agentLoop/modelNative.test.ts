// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';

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
import { reply, type Scenario } from './nativeModelFixture';
import type { TurnStore } from './turnStore';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  resolveProviderResponseApiMode: vi.fn(),
}));
vi.mock('./attempts', () => ({ finalizeAttempt: vi.fn() }));
vi.mock('./hostHooks', () => ({ notifyStep: vi.fn(async () => {}) }));

const db = {} as LobeChatDatabase;

describe.each(['anthropic', 'openai', 'chat'])('native %s action boundary', (protocol) => {
  const provider = protocol === 'chat' ? 'openai' : protocol;
  const cases: Scenario[] =
    protocol === 'chat'
      ? ['function', 'eof', 'usageOnly', 'combined', 'length']
      : ['function', 'untraced', 'hosted', 'mixed', 'eof', 'partialHosted'];
  if (protocol === 'anthropic') cases.push('usageOnly');
  if (protocol !== 'chat') cases.push('search', 'searchFunction');
  it.each(cases)('handles %s exactly once', async (scenario) => {
    const requests: Record<string, unknown>[] = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk.toString();
      requests.push(JSON.parse(body));
      reply(res, protocol, scenario);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('local socket unavailable');
    const model =
      provider === 'anthropic' ? 'claude-sonnet-4' : protocol === 'chat' ? 'gpt-4o-mini' : 'gpt-5';
    const input = create(StreamModelRequestSchema, {
      attemptId: 'attempt-fixture',
      epoch: 1n,
      requestKey: 'request',
      turnId: provider + '-' + scenario,
      provider,
      model,
      planDigest: 'source',
      iterationNo: 1,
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
        // The host decided on the provider's search when it built the plan.
        ...(scenario.startsWith('search') && {
          contextJson: JSON.stringify({
            insertions: [],
            modelParameters: { enabledSearch: true },
            sources: [],
          }),
        }),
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
      protocol === 'chat' ? 'chatCompletion' : provider === 'openai' ? 'responses' : undefined,
    );
    try {
      const frames = await Array.fromAsync(
        streamModel(db, store, input, new AbortController().signal),
      );
      const final = frames.at(-1)!;
      expect(requests.length).toBe(1);
      if (protocol === 'openai') {
        expect(requests[0].store).toBe(false);
        expect(requests[0]).not.toHaveProperty('previous_response_id');
      }
      expect(final.complete).toBe(true);
      expect(final.responseId).toBe('');
      expect(final.evidence?.mappingJson).not.toContain('private_response_handle');
      if (scenario === 'search') {
        expect(JSON.stringify(requests[0].tools)).toContain('web_search');
        expect(final.evidence).toMatchObject({ disposition: 'sent', errorClass: '' });
        expect(final.finishReason).toBe('stop');
        // The provider already ran its search. It is not a call for this host.
        expect(final.toolCalls).toEqual([]);
        expect(frames.map((frame) => frame.textDelta).join('')).toBe('done');
      } else if (['function', 'untraced', 'combined', 'searchFunction'].includes(scenario)) {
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
        if (scenario === 'usageOnly' || scenario === 'length') {
          expect(final.evidence?.errorClass).toBe('provider_stream_unconfirmed');
          expect(final.usage?.totalTokens).toBeDefined();
        } else if (scenario !== 'eof')
          expect(final.evidence?.errorClass).toBe('provider_action_unverified');
        expect(vi.mocked(finalizeAttempt).mock.calls.at(-1)?.[2]).toBe('unknown');
      }
    } finally {
      releasePrefix(input);
      server.closeAllConnections();
      server.close();
    }
  });
});

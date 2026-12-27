import { findLatestWorkRootOperationId, parse } from '@lobechat/conversation-flow';
import {
  AgentRuntimeErrorType,
  ChatErrorType,
  type ChatMessageError,
  type UIChatMessage,
} from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { projectSharedTopicMessages } from './projectSharedTopicMessages';

const rawError = {
  body: {
    error: { message: 'sensitive upstream diagnostic' },
    provider: 'example',
    traceId: 'trace-123',
  },
  message: '400 sensitive upstream diagnostic',
  type: AgentRuntimeErrorType.UpstreamGatewayError,
} satisfies ChatMessageError;

const message = (id: string, extra: Partial<UIChatMessage> = {}): UIChatMessage => ({
  content: 'Shared answer',
  createdAt: 1,
  id,
  role: 'assistant',
  updatedAt: 1,
  ...extra,
});

describe('projectSharedTopicMessages', () => {
  it('removes stored upstream diagnostics from nested runtime error fields', () => {
    const messages = [
      message('group', {
        children: [
          {
            content: 'Step',
            council: [message('council', { error: rawError })],
            error: rawError,
            id: 'step',
            tools: [
              {
                apiName: 'search',
                arguments: '{}',
                id: 'tool-1',
                identifier: 'builtin',
                result: {
                  content: 'Public result',
                  error: 'internal tool failure',
                  id: 'result-1',
                },
                type: 'builtin',
              },
            ],
          },
        ],
        compressedMessages: [message('compressed', { error: rawError })],
        error: rawError,
        members: [message('member', { error: rawError })],
        pluginError: { message: 'internal plugin failure' },
        tasks: [message('nested-task', { error: rawError })],
      }),
    ];

    const result = projectSharedTopicMessages(messages);
    const safeError = {
      body: { traceId: 'trace-123' },
      type: ChatErrorType.InternalServerError,
    };

    expect(result[0].error).toEqual(safeError);
    expect(result[0].children?.[0].error).toEqual(safeError);
    expect(result[0].children?.[0].council?.[0].error).toEqual(safeError);
    expect(result[0].compressedMessages?.[0].error).toEqual(safeError);
    expect(result[0].members?.[0].error).toEqual(safeError);
    expect(result[0].tasks?.[0].error).toEqual(safeError);
    expect(result[0].children?.[0].tools?.[0].result).toMatchObject({
      content: 'Public result',
      error: undefined,
    });
    expect(result[0].pluginError).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('sensitive upstream diagnostic');
    expect(messages[0].error).toEqual(rawError);
  });

  it('keeps normal shared content and discards malformed diagnostic identifiers', () => {
    const input = [
      message('answer', {
        content: 'The model answer',
        error: {
          body: { traceId: { value: 'invalid' } },
          message: 'secret',
          type: AgentRuntimeErrorType.UpstreamGatewayError,
        },
      }),
    ];

    const result = projectSharedTopicMessages(input);

    expect(result[0].content).toBe('The model answer');
    expect(result[0].error).toEqual({ type: ChatErrorType.InternalServerError });
  });

  it('redacts stored errors in compressed comparison columns', () => {
    const { flatList } = parse([
      message('question', {
        content: 'Compare these answers',
        metadata: { compare: true },
        role: 'user',
      }),
      message('answer-1', { error: rawError, parentId: 'question' }),
      message('answer-2', { parentId: 'question' }),
    ]);

    expect(flatList.some((item) => item.columns?.length === 2)).toBe(true);
    expect(JSON.stringify(flatList)).toContain('sensitive upstream diagnostic');

    const result = projectSharedTopicMessages([
      message('compressed', { compressedMessages: flatList, role: 'compressedGroup' }),
    ]);

    expect(JSON.stringify(result)).not.toContain('sensitive upstream diagnostic');
    expect(
      result[0].compressedMessages?.find((item) => item.columns?.length === 2)?.columns?.[0][0]
        .error,
    ).toEqual({
      body: { traceId: 'trace-123' },
      type: ChatErrorType.InternalServerError,
    });
  });

  it('exposes no operation id, wherever the run recorded it', () => {
    const operationId = 'op_1700000000000_agt_owner_tpc_shared_abc';
    const intervention = { operationId, status: 'approved' as const };
    const tool = {
      apiName: 'callSubAgent',
      arguments: '{}',
      id: 'tool-1',
      identifier: 'lobe-agent',
      intervention,
      type: 'builtin' as const,
    };
    const metadata = {
      finishType: 'end_turn',
      heterogeneousToolStateOperationId: operationId,
      operationId,
      work: { rootOperationId: operationId, userMessageId: 'question' },
    };
    const run = (id: string): UIChatMessage =>
      message(id, {
        children: [
          {
            content: 'Step',
            council: [message(`${id}-council`, { metadata })],
            id: `${id}-step`,
            metadata,
            tools: [
              {
                ...tool,
                result: {
                  content: 'Public result',
                  id: `${id}-result`,
                  state: { runs: [{ status: 'done', subOperationId: operationId }] },
                },
              },
            ],
          },
        ],
        metadata,
        plugin: tool,
        pluginIntervention: intervention,
        pluginState: { operationId, operationIds: [operationId], status: 'done' },
        tools: [tool],
      });

    const input = [
      run('reply'),
      message('nested', {
        columns: [[run('column')]],
        compressedMessages: [run('compressed')],
        members: [run('member')],
        tasks: [run('task')],
      }),
      message('verify', { metadata: { verifyOperationId: operationId }, role: 'verify' }),
    ];

    const result = projectSharedTopicMessages(input);

    expect(JSON.stringify(result)).not.toContain(operationId);
    expect(result[0].pluginState).toEqual({ status: 'done' });
    expect(result[0].children?.[0].tools?.[0]).toMatchObject({
      intervention: { status: 'approved' },
      result: { content: 'Public result', state: { runs: [{ status: 'done' }] } },
    });
    // The round is still marked as one that ended with work, without naming the operation.
    expect(findLatestWorkRootOperationId(result[0].metadata, result[0].children)).toBe(
      'reply-step',
    );
    expect(input[0].metadata?.operationId).toBe(operationId);
  });

  it('shares only the metadata the page renders', () => {
    const rendered = {
      activeBranchIndex: 1,
      finishType: 'end_turn',
      performance: { tps: 10 },
      reactions: [{ count: 1, emoji: '👍', users: ['user'] }],
      signal: {
        sourceToolCallId: 'call-1',
        sourceToolName: 'Monitor',
        type: 'tool-stdout' as const,
      },
      totalTokens: 12,
      usage: { totalTokens: 12 },
    };

    const [result] = projectSharedTopicMessages([
      message('answer', {
        metadata: {
          ...rendered,
          contextReplay: {
            changes: [],
            invocationId: 'invocation',
            sessionKey: 'session',
            sourceIds: [],
            system: [{ content: 'private system prompt', role: 'system' }],
            version: 1,
          },
          heteroSessionId: 'native-session',
          sourceDevice: { id: 'device-1', name: 'Owner laptop' },
        },
      }),
    ]);

    expect(result.metadata).toEqual(rendered);
  });
});

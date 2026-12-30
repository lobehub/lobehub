import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import type { Message } from '../types/shared';

const conversation = (assistantError?: Message['error']): Message[] => [
  { content: 'open the PR', createdAt: 1, id: 'user-1', role: 'user', updatedAt: 1 },
  {
    content: '',
    createdAt: 2,
    error: assistantError,
    id: 'assistant-1',
    parentId: 'user-1',
    role: 'assistant',
    tools: [
      {
        apiName: 'askUserQuestion',
        arguments: '{}',
        id: 'cc-permission-1',
        identifier: 'claude-code',
        result_msg_id: 'tool-1',
        type: 'builtin',
      },
    ],
    updatedAt: 2,
  },
  {
    content: '',
    createdAt: 3,
    id: 'tool-1',
    parentId: 'assistant-1',
    plugin: {
      apiName: 'askUserQuestion',
      arguments: '{}',
      identifier: 'claude-code',
      type: 'builtin',
    },
    pluginIntervention: { operationId: 'op-1', status: 'pending' },
    role: 'tool',
    tool_call_id: 'cc-permission-1',
    updatedAt: 3,
  },
];

const foldedIntervention = (messages: Message[]) => {
  const group = parse(messages).flatList.find((msg) => msg.role === 'assistantGroup');
  return group?.children?.flatMap((block) => block.tools ?? [])[0]?.intervention;
};

describe('a card left pending by an abandoned turn', () => {
  it('folds as withdrawn, so it neither fails on submit nor hides the input', () => {
    const intervention = foldedIntervention(
      conversation({
        body: { reason: 'inactivity_watchdog' },
        message: 'Operation abandoned: inactivity_watchdog',
        type: 'OperationInactivityTimeout',
      }),
    );

    expect(intervention).toEqual({
      operationId: 'op-1',
      rejectedReason: 'session_ended',
      status: 'aborted',
    });
  });

  it('stays pending while its turn is still live', () => {
    expect(foldedIntervention(conversation())).toEqual({ operationId: 'op-1', status: 'pending' });
  });

  it('stays pending under any other turn error', () => {
    expect(foldedIntervention(conversation({ message: 'boom', type: 'ProviderBizError' }))).toEqual(
      { operationId: 'op-1', status: 'pending' },
    );
  });
});

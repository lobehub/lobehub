import { beforeEach, describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat/store';

import { operationSelectors } from './selectors';

const state = () => useChatStore.getState();
const modelWait = { messageId: 'second', stage: 'first_chunk' as const, startedAt: 1 };
const { getModelWaitByMessages, isRunKeptWaitingByModel } = operationSelectors;

/** A run that wrote two messages, and thinks at the end of the second one. */
const start = () => {
  const context = { agentId: 'agent', topicId: 'topic' };
  const { operationId } = state().startOperation({ context, type: 'execServerAgentRuntime' });
  for (const id of ['first', 'second']) state().associateMessageWithOperation(id, operationId);
  state().startOperation({
    context: { ...context, messageId: 'second' },
    parentOperationId: operationId,
    type: 'reasoning',
  });
  return operationId;
};

beforeEach(() => useChatStore.setState(useChatStore.getInitialState()));

describe('a model that keeps a run waiting', () => {
  it('is shown on the answer it is for, which may be thinking', () => {
    const operationId = start();
    expect(getModelWaitByMessages(['first', 'second'])(state())).toBeUndefined();
    expect(isRunKeptWaitingByModel('second')(state())).toBe(false);

    state().updateOperationMetadata(operationId, { modelWait });
    expect(getModelWaitByMessages(['first', 'second'])(state())).toEqual(modelWait);
    expect(getModelWaitByMessages(['first'])(state())).toBeUndefined();
    // Every other loading text of the run gives way to it.
    expect(isRunKeptWaitingByModel('first')(state())).toBe(true);

    state().updateOperationMetadata(operationId, { modelWait: undefined });
    expect(getModelWaitByMessages(['second'])(state())).toBeUndefined();
  });

  it.each(['completeOperation', 'cancelOperation'] as const)('is gone after %s', (end) => {
    const operationId = start();
    state().updateOperationMetadata(operationId, { modelWait });
    void state()[end](operationId);
    expect(getModelWaitByMessages(['second'])(state())).toBeUndefined();
    expect(isRunKeptWaitingByModel('second')(state())).toBe(false);
  });
});

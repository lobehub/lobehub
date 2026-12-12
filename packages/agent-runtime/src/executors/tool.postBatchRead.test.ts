import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import type { AgentInstruction, AgentState } from '../types';
import { callToolsBatch } from './tool';
import { createState, createToolCall, createToolExecutorFixture } from './tool.testUtils';

const batch = (toolsCalling = [createToolCall('call-a'), createToolCall('call-b')]) =>
  ({
    payload: { parentMessageId: 'assistant-1', toolsCalling },
    type: 'call_tools_batch',
  }) as AgentInstruction;

const entryMessages = (): AgentState['messages'] => [
  { content: 'hi', id: 'user-1', role: 'user' },
  { content: '', id: 'assistant-1', role: 'assistant' },
];

describe('callToolsBatch post-batch message read (T-15307)', () => {
  let query: Mock;
  let runTool: Mock;
  let host: AgentRuntimeHost;

  beforeEach(() => {
    ({ query, runTool, host } = createToolExecutorFixture() as any);
    (host.transports.messages as any).rehydratesAtStepEntry = true;
  });

  it('skips the read and marks the list stale when the host rehydrates at step entry', async () => {
    const { newState, nextContext } = await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages() }),
    );

    expect(query).not.toHaveBeenCalled();
    expect(newState.messages).toEqual(entryMessages());
    expect(newState.messagesStale).toBe(true);
    expect(nextContext?.phase).toBe('tools_batch_result');
  });

  it('reads when the host does not rehydrate at step entry', async () => {
    (host.transports.messages as any).rehydratesAtStepEntry = undefined;

    const { newState } = await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages() }),
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(newState.messagesStale).toBeUndefined();
  });

  it('reads when the working set holds a message the host will not rehydrate', async () => {
    const messages = [
      { content: 'supervisor instruction', role: 'user' },
      ...entryMessages(),
    ] as AgentState['messages'];

    await callToolsBatch(host)(batch(), createState({ messages }));

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reads when the operation has no topic to rehydrate from', async () => {
    await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages(), origin: { agentId: 'agent-1' } as any }),
    );

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('reads when the batch pauses for a deferred tool', async () => {
    runTool.mockImplementation(async (tool: { id: string }) => ({
      attempts: 1,
      result:
        tool.id === 'call-b'
          ? { content: '', deferred: true, state: {}, success: true }
          : { content: 'ok', state: {}, success: true },
    }));

    const { newState } = await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages() }),
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(newState.messagesStale).toBeUndefined();
  });

  it('reads when a call was interrupted and settled by this batch', async () => {
    runTool.mockImplementation(async (tool: { id: string }) =>
      tool.id === 'call-b'
        ? { attempts: 1, interrupted: true }
        : { attempts: 1, result: { content: 'ok', state: {}, success: true } },
    );

    await callToolsBatch(host)(batch(), createState({ messages: entryMessages() }));

    expect(query).toHaveBeenCalledTimes(1);
  });
});

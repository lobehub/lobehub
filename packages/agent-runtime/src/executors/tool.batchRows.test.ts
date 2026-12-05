import type { Mock } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import type { AgentInstruction, AgentState } from '../types';
import { callToolsBatch } from './tool';
import { createState, createToolCall, createToolExecutorFixture } from './tool.testUtils';

const batch = (
  toolsCalling = [createToolCall('call-a'), createToolCall('call-b')],
  existingToolMessageIds?: Record<string, string>,
): AgentInstruction =>
  ({
    payload: { existingToolMessageIds, parentMessageId: 'assistant-1', toolsCalling },
    type: 'call_tools_batch',
  }) as AgentInstruction;

const entryMessages = (): AgentState['messages'] => [
  { content: 'hi', id: 'user-1', role: 'user' },
  { content: '', id: 'assistant-1', role: 'assistant' },
];

describe('callToolsBatch post-batch message read (T-15307)', () => {
  let createToolMessage: Mock;
  let query: Mock;
  let runTool: Mock;
  let host: AgentRuntimeHost;

  beforeEach(() => {
    ({ createToolMessage, query, runTool, host } = createToolExecutorFixture() as any);
    createToolMessage.mockImplementation(async (params: any) => ({
      id: `row-${params.tool_call_id}`,
    }));
    (host.transports.messages as any).rehydratesAtStepEntry = true;
  });

  it('keeps the batch rows in memory instead of re-reading the topic', async () => {
    runTool.mockImplementation(async (tool: { id: string }) => ({
      attempts: 1,
      result: {
        content: `result ${tool.id}`,
        error: tool.id === 'call-b' ? { message: 'bad input' } : undefined,
        executionTime: 5,
        state: { from: tool.id },
        success: tool.id === 'call-a',
      },
    }));

    const { newState } = await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages() }),
    );

    expect(query).not.toHaveBeenCalled();
    expect(newState.messages.slice(0, 2)).toEqual(entryMessages());
    expect(newState.messages.slice(2)).toEqual([
      expect.objectContaining({
        content: 'result call-a',
        id: 'row-call-a',
        metadata: expect.objectContaining({ toolResultSuccess: true }),
        pluginError: null,
        pluginState: { from: 'call-a' },
        role: 'tool',
        tool_call_id: 'call-a',
      }),
      expect.objectContaining({
        id: 'row-call-b',
        pluginError: { message: 'bad input' },
        tool_call_id: 'call-b',
      }),
    ]);
  });

  it('marks a withheld result as rejected, as the stored row is', async () => {
    runTool.mockResolvedValue({
      attempts: 1,
      result: {
        content: 'blocked',
        state: { phase: 'beforeToolCall', reason: 'policy', type: 'blocked' },
        success: false,
      },
    });

    const { newState } = await callToolsBatch(host)(
      batch([createToolCall('call-a')]),
      createState({ messages: entryMessages() }),
    );

    expect(query).not.toHaveBeenCalled();
    expect(newState.messages.at(-1)).toEqual(
      expect.objectContaining({
        pluginIntervention: { rejectedReason: 'policy', status: 'rejected' },
      }),
    );
  });

  it('replaces an approval placeholder the batch filled in place', async () => {
    const messages = [
      ...entryMessages(),
      { content: '', id: 'placeholder-a', role: 'tool', tool_call_id: 'call-a' },
    ] as AgentState['messages'];
    (host.transports.messages as any).getToolMessage = async (id: string) => ({
      content: '',
      id,
      pluginIntervention: { status: 'approved' },
      role: 'tool',
      tool_call_id: 'call-a',
    });

    const { newState } = await callToolsBatch(host)(
      batch([createToolCall('call-a')], { 'call-a': 'placeholder-a' }),
      createState({ messages }),
    );

    expect(query).not.toHaveBeenCalled();
    expect(newState.messages).toHaveLength(3);
    expect(newState.messages[2]).toEqual(
      expect.objectContaining({ content: 'Tool result', id: 'placeholder-a', role: 'tool' }),
    );
  });

  it('keeps the raw Work payload out of the in-memory row, as the DB read does', async () => {
    runTool.mockResolvedValue({
      attempts: 1,
      result: {
        content: 'skill ran',
        state: {},
        success: true,
        workRegistration: { args: { big: 'raw' }, data: { big: 'raw' }, type: 'skill' },
      },
    });

    const { newState } = await callToolsBatch(host)(
      batch([createToolCall('call-a')]),
      createState({ messages: entryMessages() }),
    );

    expect(query).not.toHaveBeenCalled();
    expect(newState.messages.at(-1)?.metadata).not.toHaveProperty('toolWorkRegistration');
  });

  it('appends a new row when an earlier turn reused the same tool_call_id', async () => {
    const earlierTurn = { content: 'old', id: 'old-row', role: 'tool', tool_call_id: 'call-a' };
    const messages = [earlierTurn, ...entryMessages()] as AgentState['messages'];

    const { newState } = await callToolsBatch(host)(
      batch([createToolCall('call-a')]),
      createState({ messages }),
    );

    expect(newState.messages[0]).toEqual(earlierTurn);
    expect(newState.messages.at(-1)).toEqual(expect.objectContaining({ id: 'row-call-a' }));
  });

  it('re-reads when the host does not rehydrate at step entry', async () => {
    (host.transports.messages as any).rehydratesAtStepEntry = undefined;

    await callToolsBatch(host)(batch(), createState({ messages: entryMessages() }));

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('re-reads when the transport persisted a result itself', async () => {
    runTool.mockImplementation(async (tool: { id: string }) => ({
      attempts: 1,
      result: { content: 'merged elsewhere', state: {}, success: true },
      resultPersisted: tool.id === 'call-b',
      toolMessageId: tool.id === 'call-b' ? 'transport-row' : undefined,
    }));

    await callToolsBatch(host)(batch(), createState({ messages: entryMessages() }));

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('re-reads when a call failed without a result row of this batch', async () => {
    runTool.mockImplementation(async (tool: { id: string }) => {
      if (tool.id === 'call-b') throw new Error('boom');
      return { attempts: 1, result: { content: 'ok', state: {}, success: true } };
    });

    await callToolsBatch(host)(batch(), createState({ messages: entryMessages() }));

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('re-reads when the working set holds a message with no DB row', async () => {
    const messages = [
      { content: 'supervisor instruction', role: 'user' },
      ...entryMessages(),
    ] as AgentState['messages'];

    await callToolsBatch(host)(batch(), createState({ messages }));

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('re-reads when the operation has no topic to rehydrate from', async () => {
    await callToolsBatch(host)(
      batch(),
      createState({ messages: entryMessages(), origin: { agentId: 'agent-1' } as any }),
    );

    expect(query).toHaveBeenCalledTimes(1);
  });
});

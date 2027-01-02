import { type AgentState } from '@lobechat/agent-runtime';
import { type ChatToolPayload } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { type RuntimeExecutorContext } from '../context';
import { buildServerVirtualSubAgentRunner } from '../executorHelpers';

/**
 * A `callSubAgent` that went through human approval is executed in place on
 * its intervention row. The runner used to create a second placeholder anyway,
 * so the sub-agent reported into that one while the approved row stayed empty:
 * the parent's barrier never cleared and later turns read the slot as empty.
 */
describe('buildServerVirtualSubAgentRunner after tool approval', () => {
  const buildRunner = (
    existingToolMessageId: string | undefined,
    execResult: Record<string, unknown> = { operationId: 'child-op', success: true },
  ) => {
    const messageModel = {
      create: vi.fn().mockResolvedValue({ id: 'new-placeholder' }),
      deleteMessage: vi.fn(),
      updatePluginState: vi.fn().mockResolvedValue(undefined),
    };
    const execVirtualSubAgent = vi.fn().mockResolvedValue(execResult);
    const ctx = {
      execVirtualSubAgent,
      messageModel,
      operationId: 'parent-op',
      topicId: 'topic-1',
    } as unknown as RuntimeExecutorContext;

    const runner = buildServerVirtualSubAgentRunner(
      ctx,
      {
        operationId: 'parent-op',
        origin: { agentId: 'agent-1', topicId: 'topic-1' },
      } as unknown as AgentState,
      { id: 'tool-call-1' } as ChatToolPayload,
      existingToolMessageId ?? 'assistant-1',
      existingToolMessageId,
    );

    return { ctx, execVirtualSubAgent, messageModel, runner: runner! };
  };

  it('anchors the sub-agent to the approved row instead of creating a second one', async () => {
    const { execVirtualSubAgent, messageModel, runner } = buildRunner('approved-tool-row');

    const result = await runner.run({ description: 'research', instruction: 'go' });

    expect(messageModel.create).not.toHaveBeenCalled();
    expect(messageModel.updatePluginState).toHaveBeenCalledWith('approved-tool-row', {
      status: 'pending',
    });
    expect(execVirtualSubAgent).toHaveBeenCalledWith(
      expect.objectContaining({ parentMessageId: 'approved-tool-row' }),
    );
    expect(result).toMatchObject({ started: true, toolMessageId: 'approved-tool-row' });
  });

  it('keeps the approved row when the sub-agent fails to start', async () => {
    const { messageModel, runner } = buildRunner('approved-tool-row', {
      error: 'queue unavailable',
      success: false,
    });

    const result = await runner.run({ description: 'research', instruction: 'go' });

    expect(result).toMatchObject({ error: 'queue unavailable', started: false });
    expect(messageModel.deleteMessage).not.toHaveBeenCalled();
  });

  it('still creates its own placeholder when the call was not approved in place', async () => {
    const { messageModel, runner } = buildRunner(undefined);

    const result = await runner.run({ description: 'research', instruction: 'go' });

    expect(messageModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'assistant-1', pluginState: { status: 'pending' } }),
    );
    expect(result).toMatchObject({ started: true, toolMessageId: 'new-placeholder' });
  });

  // The caller stores the error as the result of the call. An empty placeholder
  // left before it hid that: the model read the first row, "still running".
  describe('when the start throws', () => {
    const run = (runner: ReturnType<typeof buildRunner>['runner']) =>
      runner.run({ background: true, description: 'research', instruction: 'go' });

    it('drops the placeholder it created and passes the error on', async () => {
      const { execVirtualSubAgent, messageModel, runner } = buildRunner(undefined);
      const error = new Error('thread table is locked');
      execVirtualSubAgent.mockRejectedValue(error);

      await expect(run(runner)).rejects.toBe(error);
      expect(messageModel.deleteMessage).toHaveBeenCalledExactlyOnceWith('new-placeholder', {
        includeShareVisitor: true,
      });
    });

    it('keeps the approved row for the result', async () => {
      const { execVirtualSubAgent, messageModel, runner } = buildRunner('approved-tool-row');
      const error = new Error('thread table is locked');
      execVirtualSubAgent.mockRejectedValue(error);

      await expect(run(runner)).rejects.toBe(error);
      expect(messageModel.create).not.toHaveBeenCalled();
      expect(messageModel.deleteMessage).not.toHaveBeenCalled();
    });

    it('still reports why it failed when the cleanup fails too', async () => {
      const { execVirtualSubAgent, messageModel, runner } = buildRunner(undefined);
      const error = new Error('thread table is locked');
      execVirtualSubAgent.mockRejectedValue(error);
      messageModel.deleteMessage.mockRejectedValue(new Error('connection lost'));

      await expect(run(runner)).rejects.toBe(error);
    });

    // A stop does not wait for the start. It has settled the row by then, and a
    // call without a row is one no provider accepts.
    it('leaves the row to a stop that came first', async () => {
      const { ctx, execVirtualSubAgent, messageModel, runner } = buildRunner(undefined);
      const stop = new AbortController();
      ctx.abortSignal = stop.signal;
      execVirtualSubAgent.mockImplementation(async () => {
        stop.abort();
        throw new Error('thread table is locked');
      });

      await expect(run(runner)).rejects.toThrow('thread table is locked');
      expect(messageModel.deleteMessage).not.toHaveBeenCalled();
    });
  });
});

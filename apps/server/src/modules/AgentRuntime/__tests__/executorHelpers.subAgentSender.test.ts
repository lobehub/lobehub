import { type AgentState } from '@lobechat/agent-runtime';
import { type ChatToolPayload, type ChatTopicBotContext } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { ServerSubAgentTransport } from '../adapters/ServerSubAgentTransport';
import { type RuntimeExecutorContext } from '../context';
import { buildServerAgentMemberRunner, buildServerVirtualSubAgentRunner } from '../executorHelpers';

/**
 * A run started by an IM message works for that message's sender. Every child
 * it spawns (callSubAgent, callAgent, group members, exec_sub_agent) keeps the
 * same sender, so it resolves device access and bot tools like its parent.
 */
const SENDER: ChatTopicBotContext = {
  applicationId: 'app-1',
  isOwner: false,
  platform: 'discord',
  platformThreadId: 'discord:guild:channel',
} as ChatTopicBotContext;

const parentState = (bot?: ChatTopicBotContext) =>
  ({
    operationId: 'parent-op',
    origin: { agentId: 'agent-1', groupId: 'group-1', topicId: 'topic-1' },
    ...(bot && { principal: { actor: { bot } } }),
  }) as unknown as AgentState;

describe('child runs inherit the IM sender of their parent', () => {
  const buildVirtualRunner = (bot?: ChatTopicBotContext) => {
    const execVirtualSubAgent = vi.fn().mockResolvedValue({ operationId: 'child-op' });
    const ctx = {
      execVirtualSubAgent,
      messageModel: { create: vi.fn().mockResolvedValue({ id: 'placeholder-id' }) },
      operationId: 'parent-op',
      topicId: 'topic-1',
    } as unknown as RuntimeExecutorContext;
    const runner = buildServerVirtualSubAgentRunner(
      ctx,
      parentState(bot),
      { id: 'tool-call-1' } as ChatToolPayload,
      'parent-message-1',
    );
    return { execVirtualSubAgent, runner };
  };

  it.each([
    ['callSubAgent', undefined],
    ['callAgent', 'target-agent'],
  ])('forwards the sender to a %s child', async (_tool, agentId) => {
    const { execVirtualSubAgent, runner } = buildVirtualRunner(SENDER);

    await runner!.run({ agentId, description: 'task', instruction: 'run hostname' });

    expect(execVirtualSubAgent).toHaveBeenCalledWith(
      expect.objectContaining({ botContext: SENDER }),
    );
  });

  it('leaves a first-party child without a sender', async () => {
    const { execVirtualSubAgent, runner } = buildVirtualRunner();

    await runner!.run({ description: 'task', instruction: 'run hostname' });

    expect(execVirtualSubAgent.mock.calls[0][0].botContext).toBeUndefined();
  });

  it('forwards the sender to each group member', async () => {
    const execGroupMember = vi.fn().mockResolvedValue({ operationId: 'op-m', started: true });
    const ctx = {
      execGroupMember,
      messageModel: {
        create: vi.fn().mockResolvedValue({ id: 'group-tool-1' }),
        updateToolMessage: vi.fn(),
      },
      operationId: 'parent-op',
      topicId: 'topic-1',
    } as unknown as RuntimeExecutorContext;

    const runner = buildServerAgentMemberRunner(
      ctx,
      parentState(SENDER),
      { apiName: 'speak', arguments: '{}', id: 'call_1', identifier: 'x', type: 'builtin' },
      'sup-msg-1',
    );
    await runner!.run({
      members: [{ agentId: 'agt_carol', instruction: 'go' }],
      mode: 'isolated',
      onComplete: 'resume',
    });

    expect(execGroupMember).toHaveBeenCalledWith(expect.objectContaining({ botContext: SENDER }));
  });

  it('forwards the sender through the sub-agent transport', async () => {
    const execSubAgent = vi.fn().mockResolvedValue({ success: true });
    const execVirtualSubAgent = vi.fn().mockResolvedValue({ success: true });
    const transport = new ServerSubAgentTransport({
      botContext: SENDER,
      execSubAgent,
      execVirtualSubAgent,
    } as unknown as RuntimeExecutorContext);
    const params = {
      agentId: 'agent-2',
      instruction: 'do it',
      parentMessageId: 'msg-1',
      parentOperationId: 'parent-op',
      topicId: 'topic-1',
    };

    await transport.execSubAgent(params);
    await transport.execVirtualSubAgent(params);

    expect(execSubAgent).toHaveBeenCalledWith(expect.objectContaining({ botContext: SENDER }));
    expect(execVirtualSubAgent).toHaveBeenCalledWith(
      expect.objectContaining({ botContext: SENDER }),
    );
  });
});

import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { RequestTrigger, ThreadType } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { enqueueSelfIterationRun } from '../enqueueSelfIterationRun';

const { mockExecAgent, mockThreadCreate } = vi.hoisted(() => ({
  mockExecAgent: vi.fn(),
  mockThreadCreate: vi.fn(),
}));

vi.mock('@/database/models/thread', () => ({
  ThreadModel: class {
    create = mockThreadCreate;
  },
}));

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = mockExecAgent;
  },
}));

describe('enqueueSelfIterationRun', () => {
  const db = {} as any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecAgent.mockResolvedValue({
      operationId: 'op_self_iter_1',
      topicId: 'tpc_builtin_1',
    });
  });

  it('omits topicId when sourceMessageId is absent so internal prompts do not leak into the user topic', async () => {
    const marker = {
      agentId: 'agt_user_1',
      kind: 'self-feedback-intent' as const,
      sourceId: 'self-feedback-intent:user_1:agt_user_1:operation:op_1:call_1',
      topicId: 'tpc_user_chat_1',
    };

    const result = await enqueueSelfIterationRun({
      agentId: 'agt_user_1',
      db,
      marker,
      prompt: 'Self-iteration context JSON: {}',
      slug: BUILTIN_AGENT_SLUGS.selfFeedbackIntent,
      topicId: 'tpc_user_chat_1',
      userId: 'user_1',
    });

    expect(mockThreadCreate).not.toHaveBeenCalled();
    expect(mockExecAgent).toHaveBeenCalledTimes(1);

    const execArgs = mockExecAgent.mock.calls[0][0];
    expect(execArgs.appContext).toEqual({
      agentSignal: marker,
      scope: 'chat',
      suppressSignal: true,
    });
    expect(execArgs.appContext.topicId).toBeUndefined();
    expect(execArgs.appContext.threadId).toBeUndefined();
    expect(execArgs.slug).toBe(BUILTIN_AGENT_SLUGS.selfFeedbackIntent);
    expect(execArgs.trigger).toBe(RequestTrigger.AgentSignal);
    expect(result).toEqual({
      operationId: 'op_self_iter_1',
      topicId: 'tpc_builtin_1',
    });
  });

  it('attaches topicId and isolation threadId when both topicId and sourceMessageId are provided', async () => {
    mockThreadCreate.mockResolvedValue({ id: 'thd_iso_1' });
    mockExecAgent.mockResolvedValue({
      operationId: 'op_self_iter_2',
      topicId: 'tpc_user_chat_1',
    });

    const marker = {
      agentId: 'agt_user_1',
      kind: 'skill' as const,
      sourceId: 'source_1',
      topicId: 'tpc_user_chat_1',
    };

    const result = await enqueueSelfIterationRun({
      agentId: 'agt_user_1',
      db,
      marker,
      prompt: 'Skill feedback prompt',
      slug: BUILTIN_AGENT_SLUGS.skillManagement,
      sourceMessageId: 'msg_assistant_1',
      threadTitle: 'Agent Signal Skill',
      topicId: 'tpc_user_chat_1',
      userId: 'user_1',
    });

    expect(mockThreadCreate).toHaveBeenCalledWith({
      agentId: 'agt_user_1',
      sourceMessageId: 'msg_assistant_1',
      title: 'Agent Signal Skill',
      topicId: 'tpc_user_chat_1',
      type: ThreadType.Isolation,
    });
    expect(mockExecAgent.mock.calls[0][0].appContext).toEqual({
      agentSignal: marker,
      scope: 'chat',
      sourceMessageId: 'msg_assistant_1',
      suppressSignal: true,
      threadId: 'thd_iso_1',
      topicId: 'tpc_user_chat_1',
    });
    expect(result).toEqual({
      operationId: 'op_self_iter_2',
      threadId: 'thd_iso_1',
      topicId: 'tpc_user_chat_1',
    });
  });

  it('omits topicId and sourceMessageId when isolation thread creation fails instead of leaking into the main topic', async () => {
    mockThreadCreate.mockRejectedValue(new Error('db write failed'));

    const marker = {
      agentId: 'agt_user_1',
      kind: 'skill' as const,
      sourceId: 'source_2',
      topicId: 'tpc_user_chat_1',
    };

    const result = await enqueueSelfIterationRun({
      agentId: 'agt_user_1',
      db,
      marker,
      prompt: 'Skill feedback prompt',
      slug: BUILTIN_AGENT_SLUGS.skillManagement,
      sourceMessageId: 'msg_assistant_1',
      topicId: 'tpc_user_chat_1',
      userId: 'user_1',
    });

    const execArgs = mockExecAgent.mock.calls[0][0];
    expect(execArgs.appContext).toEqual({
      agentSignal: marker,
      scope: 'chat',
      suppressSignal: true,
    });
    expect(execArgs.appContext.topicId).toBeUndefined();
    expect(execArgs.appContext.threadId).toBeUndefined();
    expect(execArgs.appContext.sourceMessageId).toBeUndefined();
    expect(result).toEqual({
      operationId: 'op_self_iter_1',
      topicId: 'tpc_builtin_1',
    });
  });
});

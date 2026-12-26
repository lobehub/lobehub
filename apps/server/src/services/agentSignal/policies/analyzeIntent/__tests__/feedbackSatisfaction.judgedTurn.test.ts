// @vitest-environment node
import type { SourceAgentUserMessage } from '@lobechat/agent-signal/source';
import { describe, expect, it, vi } from 'vitest';

import { createRuntimeProcessorContext } from '../../../runtime/context';
import type { JudgedTurn } from '../../../services/judgedTurn';
import {
  createFeedbackSatisfactionJudgeProcessor,
  type FeedbackSatisfactionTurnStore,
} from '../feedbackSatisfaction';

const source = (
  payload: Partial<SourceAgentUserMessage['payload']> = {},
): SourceAgentUserMessage => ({
  chain: { chainId: 'chain:s1', rootSourceId: 's1' },
  payload: {
    agentId: 'agent_1',
    message: '不对，表格少了一列',
    messageId: 'msg_user_2',
    topicId: 'topic_1',
    ...payload,
  },
  scopeKey: 'topic:topic_1',
  sourceId: 's1',
  sourceType: 'agent.user.message',
  timestamp: 1_710_000_000_000,
});

const verdict = {
  confidence: 0.92,
  evidence: [{ cue: 'correction', excerpt: '不对' }],
  labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
  reason: 'user corrects the table',
  result: 'not_satisfied' as const,
};

const turn = (overrides: Partial<JudgedTurn> = {}): JudgedTurn => ({
  agentId: 'agent_1',
  fault: null,
  operationId: 'op_root',
  reply: 'Here is the table.',
  targetMessageId: 'msg_assistant_1',
  topicId: 'topic_1',
  ...overrides,
});

const setup = (store: Partial<FeedbackSatisfactionTurnStore>) => {
  const judge = { judgeSatisfaction: vi.fn().mockResolvedValue(verdict) };
  const turnStore: FeedbackSatisfactionTurnStore = {
    resolve: vi.fn().mockResolvedValue(turn()),
    save: vi.fn().mockResolvedValue(undefined),
    ...store,
  };
  const processor = createFeedbackSatisfactionJudgeProcessor({ judge, turnStore });
  const ctx = createRuntimeProcessorContext({
    backend: { getGuardState: vi.fn(), touchGuardState: vi.fn() },
    scopeKey: 'topic:topic_1',
  });

  return { ctx, judge, processor, turnStore };
};

describe('feedbackSatisfactionJudge judged turn', () => {
  it('hands the judge the previous reply and fault, then stores the verdict on the operation', async () => {
    const { ctx, judge, processor, turnStore } = setup({
      resolve: vi.fn().mockResolvedValue(turn({ fault: 'tool' })),
    });

    const result = await processor.handle(source(), ctx);

    expect(turnStore.resolve).toHaveBeenCalledWith('msg_user_2');
    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message: '不对，表格少了一列',
      priorTurn: { fault: 'tool', reply: 'Here is the table.' },
      serializedContext: undefined,
    });
    expect(turnStore.save).toHaveBeenCalledWith({
      payload: expect.objectContaining(verdict),
      triggerMessageId: 'msg_user_2',
      turn: expect.objectContaining({ fault: 'tool', operationId: 'op_root' }),
    });
    expect(result).toEqual(expect.objectContaining({ status: 'dispatch' }));
  });

  it('skips the parent-chain read for a first message', async () => {
    const { ctx, judge, processor, turnStore } = setup({});

    await processor.handle(source({ isConversationRoot: true }), ctx);

    expect(turnStore.resolve).not.toHaveBeenCalled();
    expect(judge.judgeSatisfaction).not.toHaveBeenCalled();
  });

  it('judges without context and stores nothing when the reply has no operation', async () => {
    const { ctx, judge, processor, turnStore } = setup({
      resolve: vi.fn().mockResolvedValue(turn({ operationId: null })),
    });

    await processor.handle(source(), ctx);

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith(
      expect.objectContaining({ priorTurn: { fault: null, reply: 'Here is the table.' } }),
    );
    expect(turnStore.save).not.toHaveBeenCalled();
  });

  it('keeps the feedback signal when reading or storing the turn fails', async () => {
    const { ctx, judge, processor } = setup({
      resolve: vi.fn().mockRejectedValue(new Error('db down')),
    });

    const result = await processor.handle(source(), ctx);

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith(
      expect.not.objectContaining({ priorTurn: expect.anything() }),
    );
    expect(result).toEqual(expect.objectContaining({ status: 'dispatch' }));

    const failingSave = setup({ save: vi.fn().mockRejectedValue(new Error('write failed')) });
    const saved = await failingSave.processor.handle(source(), failingSave.ctx);
    expect(saved).toEqual(expect.objectContaining({ status: 'dispatch' }));
  });
});

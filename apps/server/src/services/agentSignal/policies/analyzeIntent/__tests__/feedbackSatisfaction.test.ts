// @vitest-environment node
import type { SourceAgentUserMessage } from '@lobechat/agent-signal/source';
import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { createRuntimeProcessorContext } from '../../../runtime/context';
import { createFeedbackSatisfactionJudgeProcessor } from '../feedbackSatisfaction';
import { createFeedbackTestContext } from './testUtils';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
}));

const createUserMessageSource = (
  sourceId: string,
  message: string,
  serializedContext = 'topic=repo-review;assistant_behavior=verbose',
  intents: SourceAgentUserMessage['payload']['intents'] = ['document', 'memory'],
): SourceAgentUserMessage => ({
  chain: { chainId: `chain:${sourceId}`, rootSourceId: sourceId },
  payload: {
    agentId: 'agent_1',
    documentPayload: { section: 'answer-style' },
    intents,
    memoryPayload: { preplanned: true },
    message,
    messageId: `msg:${sourceId}`,
    serializedContext,
    topicId: 'topic_1',
  },
  scopeKey: 'topic:thread_1',
  sourceId,
  sourceType: 'agent.user.message',
  timestamp: 1_710_000_000_000,
});

describe('feedbackSatisfactionJudge', () => {
  const mockGenerateObject = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(initModelRuntimeFromDB).mockResolvedValue({
      generateObject: mockGenerateObject,
    } as never);
  });

  it('uses the injected judge, passes only message and serializedContext, and skips guards', async () => {
    const getGuardState = vi.fn().mockResolvedValue({});
    const touchGuardState = vi.fn().mockResolvedValue({});
    const judge = {
      judgeSatisfaction: vi.fn().mockResolvedValue({
        confidence: 0.94,
        evidence: [{ cue: 'requested correction', excerpt: 'Cut the padding.' }],
        labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
        reason: 'explicit dissatisfaction with answer style',
        result: 'not_satisfied',
      }),
    };
    const ctx = createRuntimeProcessorContext({
      backend: {
        getGuardState,
        touchGuardState,
      },
      scopeKey: 'topic:thread_1',
    });

    const processor = createFeedbackSatisfactionJudgeProcessor({ judge });
    const result = await processor.handle(
      createUserMessageSource('source_1', 'Cut the padding.'),
      ctx,
    );

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message: 'Cut the padding.',
      serializedContext: 'topic=repo-review;assistant_behavior=verbose',
    });
    expect(getGuardState).not.toHaveBeenCalled();
    expect(touchGuardState).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              agentId: 'agent_1',
              confidence: 0.94,
              evidence: [{ cue: 'requested correction', excerpt: 'Cut the padding.' }],
              message: 'Cut the padding.',
              messageId: 'msg:source_1',
              reason: 'explicit dissatisfaction with answer style',
              result: 'not_satisfied',
              serializedContext: 'topic=repo-review;assistant_behavior=verbose',
              sourceHints: {
                documentPayload: { section: 'answer-style' },
                intents: ['document', 'memory'],
                memoryPayload: { preplanned: true },
              },
              topicId: 'topic_1',
            }),
            signalType: 'signal.feedback.satisfaction',
          }),
        ],
        status: 'dispatch',
      }),
    );
  });

  it('uses the default model-backed judge when db and userId are provided', async () => {
    mockGenerateObject.mockResolvedValue({
      confidence: 0.88,
      also: ['approve', 'set_rule'],
      aspect: null,
      emotion: 'positive',
      evidence: [{ cue: 'positive approval', excerpt: 'This structure works.' }],
      reaction: 'approve',
      reason: 'clear approval of the new structure',
    });

    const ctx = createFeedbackTestContext();

    const processor = createFeedbackSatisfactionJudgeProcessor({
      db: {} as LobeChatDatabase,
      model: 'gpt-test',
      provider: 'openai',
      userId: 'user_1',
    });
    const result = await processor.handle(
      createUserMessageSource('source_2', 'This structure works.'),
      ctx,
    );

    expect(initModelRuntimeFromDB).toHaveBeenCalledWith(
      {} as LobeChatDatabase,
      'user_1',
      'openai',
      undefined,
    );
    expect(mockGenerateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          expect.objectContaining({
            content: expect.stringContaining('You read how a user reacted'),
            role: 'system',
          }),
          expect.objectContaining({
            content: expect.stringContaining(
              'serializedContext="topic=repo-review;assistant_behavior=verbose"',
            ),
            role: 'user',
          }),
        ],
        model: 'gpt-test',
      }),
      expect.objectContaining({
        metadata: { trigger: RequestTrigger.AgentSignal },
        tracing: {
          promptVersion: 'v3',
          scenario: 'signal_feedback_satisfaction',
          schemaName: 'agent_signal_feedback_satisfaction',
        },
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              result: 'satisfied',
              reason: 'clear approval of the new structure',
            }),
          }),
        ],
      }),
    );
  });

  it('stores the normalized labels of the model on the judged turn', async () => {
    mockGenerateObject.mockResolvedValue({
      also: ['correct', 'follow_up'],
      aspect: 'content',
      confidence: 0.8,
      emotion: 'calm',
      evidence: [],
      reaction: 'follow_up',
      reason: 'asks and points out a mistake',
    });
    const save = vi.fn().mockResolvedValue(undefined);
    const processor = createFeedbackSatisfactionJudgeProcessor({
      db: {} as LobeChatDatabase,
      turnStore: {
        resolve: vi.fn().mockResolvedValue({
          agentId: 'agent_1',
          fault: null,
          operationId: 'op_1',
          reply: 'answer',
          targetMessageId: 'msg_a',
          topicId: 'topic_1',
        }),
        save,
      },
      userId: 'user_1',
    });

    await processor.handle(
      createUserMessageSource('source_3', '为什么是 5？应该是 6'),
      createFeedbackTestContext(),
    );

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          labels: { aspect: ['content'], emotion: ['calm'], reaction: ['follow_up', 'correct'] },
          result: 'not_satisfied',
        }),
      }),
    );
  });

  it('fails fast when no judge or runtime context is configured', () => {
    expect(() => createFeedbackSatisfactionJudgeProcessor()).toThrow(
      'Feedback satisfaction judge requires either an injected judge or both db and userId.',
    );
  });

  /**
   * @example
   * explicit skill-management wording still uses the satisfaction judge; skill intent is resolved later.
   */
  it('keeps explicit skill-management wording in the satisfaction stage', async () => {
    const judge = {
      judgeSatisfaction: vi.fn().mockResolvedValue({
        confidence: 0.81,
        evidence: [
          {
            cue: 'accepted draft',
            excerpt: 'SKILL.md 草稿可以用',
          },
        ],
        labels: { emotion: ['calm'], reaction: ['approve'] },
        reason: 'positive acceptance of the foreground draft',
        result: 'satisfied',
      }),
    };
    const ctx = createFeedbackTestContext();
    const processor = createFeedbackSatisfactionJudgeProcessor({ judge });
    const result = await processor.handle(
      createUserMessageSource(
        'source_skill_convert',
        '刚才 chat agent 写的 SKILL.md 草稿可以用，把它转成真正的 skills/bundle。',
        'topic=repo-review',
        ['skill'],
      ),
      ctx,
    );

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message: '刚才 chat agent 写的 SKILL.md 草稿可以用，把它转成真正的 skills/bundle。',
      serializedContext: 'topic=repo-review',
    });
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              reason: 'positive acceptance of the foreground draft',
              result: 'satisfied',
            }),
          }),
        ],
      }),
    );
  });

  it('keeps explicit skill merge requests in the satisfaction judge', async () => {
    const judge = {
      judgeSatisfaction: vi.fn().mockResolvedValue({
        confidence: 0.84,
        evidence: [
          {
            cue: 'merge request',
            excerpt: 'combine the repeated parts',
          },
        ],
        labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
        reason: 'explicit request to change reusable workflow material',
        result: 'not_satisfied',
      }),
    };
    const ctx = createFeedbackTestContext();
    const processor = createFeedbackSatisfactionJudgeProcessor({ judge });
    const result = await processor.handle(
      createUserMessageSource(
        'source_skill_merge',
        'The PR review checklist and release-risk checklist overlap; combine the repeated parts.',
        'topic=repo-review',
        ['skill'],
      ),
      ctx,
    );

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message:
        'The PR review checklist and release-risk checklist overlap; combine the repeated parts.',
      serializedContext: 'topic=repo-review',
    });
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              reason: 'explicit request to change reusable workflow material',
              result: 'not_satisfied',
            }),
          }),
        ],
      }),
    );
  });

  it('falls back to the judge for implicit strong skill learning instructions', async () => {
    const judge = {
      judgeSatisfaction: vi.fn().mockResolvedValue({
        confidence: 0.86,
        evidence: [
          {
            cue: 'future scoped procedure reuse',
            excerpt: '以后遇到这种数据库迁移 review，就按刚才那套检查顺序来。',
          },
        ],
        labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
        reason: 'implicit but strong future skill-learning instruction',
        result: 'not_satisfied',
      }),
    };
    const ctx = createFeedbackTestContext();
    const processor = createFeedbackSatisfactionJudgeProcessor({ judge });
    const result = await processor.handle(
      createUserMessageSource(
        'source_skill_implicit_strong',
        '以后遇到这种数据库迁移 review，就按刚才那套检查顺序来。',
        'topic=database-migration-review',
        ['skill'],
      ),
      ctx,
    );

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message: '以后遇到这种数据库迁移 review，就按刚才那套检查顺序来。',
      serializedContext: 'topic=database-migration-review',
    });
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              reason: 'implicit but strong future skill-learning instruction',
              result: 'not_satisfied',
            }),
          }),
        ],
      }),
    );
  });

  it('falls back to the judge for generic weak positive skill feedback', async () => {
    const judge = {
      judgeSatisfaction: vi.fn().mockResolvedValue({
        confidence: 0.78,
        evidence: [{ cue: 'generic praise', excerpt: '这个解释挺有帮助的。' }],
        labels: { emotion: ['calm'], reaction: ['approve'] },
        reason: 'generic positive feedback without a durable learning instruction',
        result: 'satisfied',
      }),
    };
    const ctx = createFeedbackTestContext();
    const processor = createFeedbackSatisfactionJudgeProcessor({ judge });
    const result = await processor.handle(
      createUserMessageSource(
        'source_skill_weak_positive',
        '这个解释挺有帮助的。',
        'topic=debugging-help',
        ['skill'],
      ),
      ctx,
    );

    expect(judge.judgeSatisfaction).toHaveBeenCalledWith({
      message: '这个解释挺有帮助的。',
      serializedContext: 'topic=debugging-help',
    });
    expect(result).toEqual(
      expect.objectContaining({
        signals: [
          expect.objectContaining({
            payload: expect.objectContaining({
              reason: 'generic positive feedback without a durable learning instruction',
              result: 'satisfied',
            }),
          }),
        ],
      }),
    );
  });

  /**
   * @example
   * An exhausted per-user classifier budget concludes the source without a judge call.
   */
  it('does not call the judge when the classifier budget denies the call', async () => {
    const judge = { judgeSatisfaction: vi.fn() };
    const classifierBudget = vi.fn().mockResolvedValue({
      allowed: false,
      count: 201,
      kind: 'feedback-classifier',
      limit: 200,
      reason: 'exceeded',
    });
    const ctx = createRuntimeProcessorContext({
      backend: { getGuardState: vi.fn(), touchGuardState: vi.fn() },
      scopeKey: 'topic:thread_1',
    });

    const processor = createFeedbackSatisfactionJudgeProcessor({ classifierBudget, judge });
    const result = await processor.handle(
      createUserMessageSource('source_budget', 'That was wrong.'),
      ctx,
    );

    expect(classifierBudget).toHaveBeenCalledTimes(1);
    expect(judge.judgeSatisfaction).not.toHaveBeenCalled();
    expect(result).toEqual({
      concluded: { reason: 'Daily Agent Signal feedback-classifier budget exceeded (200/day).' },
      status: 'conclude',
    });
  });
});

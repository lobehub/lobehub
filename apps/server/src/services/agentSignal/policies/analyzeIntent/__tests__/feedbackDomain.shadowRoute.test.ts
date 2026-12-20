// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createFeedbackDomainResolver } from '../feedbackDomain';

const { decide, judgeDomains, record } = vi.hoisted(() => ({
  decide: vi.fn(),
  judgeDomains: vi.fn(),
  record: vi.fn(),
}));

vi.mock('../feedbackDomainAgent', () => ({
  FeedbackDomainJudgeAgentService: class {
    judgeDomains = judgeDomains;
  },
}));
vi.mock('../../../services/selfEvolutionRoute', () => ({
  SelfEvolutionRouteService: class {
    decide = decide;
    record = record;
  },
}));

const input = (agentId?: string) => ({
  agentId,
  chain: { chainId: 'c', parentNodeId: 'p', rootSourceId: 'r' },
  feedback: {
    confidence: 0.9,
    evidence: [],
    message: '页边距 1cm 左右就行',
    messageId: 'msg_1',
    reason: 'r',
    result: 'not_satisfied' as const,
  },
  source: undefined,
  sourceHints: undefined,
  topicId: 'topic_1',
});

beforeEach(() => {
  decide.mockReset().mockResolvedValue({ probability: 0.9, target: 'expertise' });
  judgeDomains.mockReset().mockResolvedValue({
    targets: [
      { confidence: 0.6, evidence: [], reason: 'a', target: 'memory' },
      { confidence: 0.8, evidence: [], reason: 'b', target: 'skill' },
    ],
  });
  record.mockReset();
});

describe('feedback domain resolver shadow routing', () => {
  it('records the shadow route next to the targets the judge chose, and returns those targets', async () => {
    const resolve = createFeedbackDomainResolver({
      feedbackDomainJudge: { db: {} as never, userId: 'user_1' },
    })!;

    const targets = await resolve(input('agent_1') as never);

    expect(targets.map((target) => target.target)).toEqual(['memory', 'skill']);
    expect(decide).toHaveBeenCalledWith('页边距 1cm 左右就行', {
      agentId: 'agent_1',
      topicId: 'topic_1',
    });
    expect(record).toHaveBeenCalledWith(
      { probability: 0.9, target: 'expertise' },
      {
        agentId: 'agent_1',
        externalId: 'feedback:msg_1',
        legacyConfidence: 0.8,
        legacyTarget: 'memory+skill',
        origin: 'feedback',
        text: '页边距 1cm 左右就行',
        topicId: 'topic_1',
      },
    );
  });

  it('skips shadow routing when the feedback carries no agent to record it under', async () => {
    const resolve = createFeedbackDomainResolver({
      feedbackDomainJudge: { db: {} as never, userId: 'user_1' },
    })!;

    await resolve(input() as never);

    expect(decide).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});

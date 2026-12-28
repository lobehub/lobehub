// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RouteModule from '../../../services/selfEvolutionRoute';
import { createFeedbackDomainResolver } from '../feedbackDomain';

const { append, decide, judgeDomains, record } = vi.hoisted(() => ({
  append: vi.fn(),
  decide: vi.fn(),
  judgeDomains: vi.fn(),
  record: vi.fn(),
}));

vi.mock('../feedbackDomainAgent', () => ({
  FeedbackDomainJudgeAgentService: class {
    judgeDomains = judgeDomains;
  },
}));
vi.mock('../../../services/selfEvolutionRoute', async (importOriginal) => {
  const actual = await importOriginal<typeof RouteModule>();
  // Keep the real threshold check; replace only the model call and the database write.
  class SelfEvolutionRouteService extends actual.SelfEvolutionRouteService {
    decide = decide;
    record = record;
  }
  return { ...actual, SelfEvolutionRouteService };
});
vi.mock('../../../services/referenceKnowledge', () => ({
  ReferenceKnowledgeService: class {
    append = append;
  },
}));

const message = 'HN 工厂面料门幅 160cm，20 元一米';
const input = (agentId?: string) => ({
  agentId,
  chain: { chainId: 'c', parentNodeId: 'p', rootSourceId: 'r' },
  feedback: {
    confidence: 0.9,
    evidence: [],
    message,
    messageId: 'msg_1',
    reason: 'r',
    result: 'neutral' as const,
  },
  source: undefined,
  sourceHints: undefined,
  topicId: 'topic_1',
});
const decision = (target: string, probability: number) => ({
  latencyMs: 1,
  model: 'jev-1.16.0',
  probabilities: { [target]: probability },
  probability,
  target,
});
const judged = [{ confidence: 0.6, evidence: [], reason: 'judge', target: 'memory' }];
const resolver = () =>
  createFeedbackDomainResolver({ feedbackDomainJudge: { db: {} as never, userId: 'user_1' } })!;

beforeEach(() => {
  append.mockReset().mockResolvedValue(1);
  decide.mockReset();
  record.mockReset();
  judgeDomains.mockReset().mockResolvedValue({ targets: judged });
});

describe('feedback domain resolver with the self-evolution router', () => {
  it('writes reference data to the reference document, leaving the judge in charge of the rest', async () => {
    decide.mockResolvedValue(decision('knowledge', 0.93));

    const targets = await resolver()(input('agent_1') as never);

    expect(targets).toEqual(judged);
    expect(append).toHaveBeenCalledWith('agent_1', [
      { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), text: message },
    ]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'knowledge' }),
      expect.objectContaining({
        acted: 'knowledge',
        externalId: 'feedback:msg_1',
        legacyConfidence: 0.6,
        legacyTarget: 'memory',
        origin: 'feedback',
      }),
    );
  });

  it('only records a route the judge already owns, or an unsure one', async () => {
    decide.mockResolvedValueOnce(decision('skill', 0.95));
    await resolver()(input('agent_1') as never);
    decide.mockResolvedValueOnce(decision('knowledge', 0.55));
    await resolver()(input('agent_1') as never);

    expect(append).not.toHaveBeenCalled();
    expect(record.mock.calls.map(([, item]) => item.acted)).toEqual([undefined, undefined]);
  });

  it('does not mark a write that added nothing new, or that failed, as acted', async () => {
    decide.mockResolvedValue(decision('knowledge', 0.93));
    append.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('db down'));

    await resolver()(input('agent_1') as never);
    const targets = await resolver()(input('agent_1') as never);

    expect(targets).toEqual(judged);
    expect(record.mock.calls.map(([, item]) => item.acted)).toEqual([undefined, undefined]);
  });

  it('leaves feedback without an agent to the judge alone', async () => {
    await resolver()(input() as never);

    expect(decide).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});

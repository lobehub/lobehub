// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RouteModule from '../../../services/selfEvolutionRoute';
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
vi.mock('../../../services/selfEvolutionRoute', async (importOriginal) => {
  const actual = await importOriginal<typeof RouteModule>();
  // Keep the real mapping and switches; replace only the model call and the database write.
  class SelfEvolutionRouteService extends actual.SelfEvolutionRouteService {
    decide = decide;
    record = record;
  }
  return { ...actual, SelfEvolutionRouteService };
});

const evidence = [{ cue: 'correction', excerpt: '页边距 1cm 左右就行' }];
const input = (agentId?: string) => ({
  agentId,
  chain: { chainId: 'c', parentNodeId: 'p', rootSourceId: 'r' },
  feedback: {
    confidence: 0.9,
    evidence,
    message: '页边距 1cm 左右就行',
    messageId: 'msg_1',
    reason: 'r',
    result: 'not_satisfied' as const,
  },
  source: undefined,
  sourceHints: undefined,
  topicId: 'topic_1',
});
const decision = (target: string, probabilities: Record<string, number>) => ({
  latencyMs: 1,
  model: 'jev-1.16.0',
  probabilities,
  probability: probabilities[target],
  target,
});
const resolver = () =>
  createFeedbackDomainResolver({ feedbackDomainJudge: { db: {} as never, userId: 'user_1' } })!;

beforeEach(() => {
  delete process.env.AGENT_SIGNAL_FEEDBACK_ROUTE;
  delete process.env.AGENT_SIGNAL_ROUTE_SHADOW;
  decide.mockReset();
  record.mockReset();
  judgeDomains.mockReset().mockResolvedValue({
    targets: [{ confidence: 0.8, evidence: [], reason: 'judge', target: 'memory' }],
  });
});

describe('feedback domain resolver routed by the self-evolution router', () => {
  it('acts on a confident router choice and records the old judge next to it', async () => {
    // The old judge would have written this standard into memory.
    decide.mockResolvedValue(decision('expertise', { expertise: 0.91, memory: 0.05 }));

    const targets = await resolver()(input('agent_1') as never);

    // Expertise has no same-turn writer yet, so nothing is written to memory.
    expect(targets).toEqual([
      {
        confidence: 0.91,
        evidence,
        reason: 'self-evolution-route: expertise p=0.91',
        target: 'none',
      },
    ]);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'expertise' }),
      expect.objectContaining({
        enforced: true,
        externalId: 'feedback:msg_1',
        legacyConfidence: 0.8,
        legacyTarget: 'memory',
        origin: 'feedback',
      }),
    );
  });

  it('maps the system role to the prompt lane and keeps a weighty runner-up in another lane', async () => {
    decide.mockResolvedValue(decision('skill', { memory: 0.02, skill: 0.72, system_role: 0.31 }));

    const targets = await resolver()(input('agent_1') as never);

    expect(targets.map((target) => target.target)).toEqual(['skill', 'prompt']);
  });

  it('falls back to the old judge when the router is unsure, and says so in the record', async () => {
    decide.mockResolvedValue(decision('memory', { expertise: 0.4, memory: 0.54 }));

    const targets = await resolver()(input('agent_1') as never);

    expect(targets).toEqual([{ confidence: 0.8, evidence: [], reason: 'judge', target: 'memory' }]);
    expect(record.mock.calls[0][1].enforced).toBe(false);
  });

  it('falls back to the old judge when the router call fails', async () => {
    decide.mockResolvedValue(undefined);

    const targets = await resolver()(input('agent_1') as never);

    expect(targets[0].reason).toBe('judge');
  });

  it('returns to the old judge with the switch, still recording the router in shadow', async () => {
    process.env.AGENT_SIGNAL_FEEDBACK_ROUTE = 'legacy';
    decide.mockResolvedValue(decision('expertise', { expertise: 0.95 }));

    const targets = await resolver()(input('agent_1') as never);

    expect(targets[0].reason).toBe('judge');
    expect(record.mock.calls[0][1].enforced).toBe(false);
  });

  it('leaves feedback without an agent to the old judge', async () => {
    await resolver()(input() as never);

    expect(decide).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});

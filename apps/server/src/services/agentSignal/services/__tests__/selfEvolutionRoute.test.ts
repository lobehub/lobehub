// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SELF_EVOLUTION_ROUTE_PIPELINE_VERSION,
  SelfEvolutionRouteService,
} from '../selfEvolutionRoute';

const { decide, recordSignalDecision } = vi.hoisted(() => ({
  decide: vi.fn(),
  recordSignalDecision: vi.fn(),
}));

vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    decide = decide;
  },
}));
vi.mock('../../persistence/recordDecision', () => ({ recordSignalDecision }));

const answer = (choice: string, probabilities: Record<string, number>) => ({
  answers: { target: { choice, probabilities, type: 'choice' } },
  model: 'jev-1.16.0',
});

const candidate = {
  agentId: 'agent_1',
  externalId: 'expertise:topic:topic_1:operation:op_1:domain_1:0',
  legacyTarget: 'expertise',
  origin: 'expertise' as const,
  text: '烫画排版时先把导出文件和原文件逐字节比对，列出 dpi',
  topicId: 'topic_1',
};

beforeEach(() => {
  decide.mockReset();
  recordSignalDecision.mockReset();
  delete process.env.AGENT_SIGNAL_ROUTE_SHADOW;
});
afterEach(() => vi.restoreAllMocks());

describe('SelfEvolutionRouteService', () => {
  it('records the router choice next to where the existing pipeline sent it, acting on nothing', async () => {
    decide.mockResolvedValue(answer('skill', { expertise: 0.01, none: 0, skill: 0.99 }));

    await new SelfEvolutionRouteService({} as never, 'user_1').route(candidate);

    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({
        questions: { target: expect.objectContaining({ type: 'choice' }) },
        state: `对话中出现的内容：${candidate.text}`,
      }),
      expect.objectContaining({
        tracing: expect.objectContaining({ scenario: 'self_evolution_route', topicId: 'topic_1' }),
      }),
    );
    const [, params] = recordSignalDecision.mock.calls[0];
    expect(params).toMatchObject({
      agentId: 'agent_1',
      decision: {
        finalReason: 'shadow',
        metadata: { extra: { agrees: false, legacyTarget: 'expertise', origin: 'expertise' } },
        outcome: 'skip',
        pipelineVersion: SELF_EVOLUTION_ROUTE_PIPELINE_VERSION,
        toTag: 'skill',
      },
      signal: {
        externalId: candidate.externalId,
        payload: { origin: 'expertise', text: candidate.text },
        source: 'self-evolution-route',
        type: 'candidate.expertise',
      },
    });
    expect(params.decision.verdicts).toEqual([
      expect.objectContaining({
        confidence: 0.99,
        mode: 'shadow',
        reason: 'skill',
        verdict: 'allow',
      }),
      expect.objectContaining({ mode: 'enforce', reason: 'expertise' }),
    ]);
  });

  it('marks a choice below the threshold as unsure instead of a route', async () => {
    decide.mockResolvedValue(answer('memory', { expertise: 0.36, memory: 0.54 }));

    await new SelfEvolutionRouteService({} as never, 'user_1').route({
      ...candidate,
      legacyTarget: 'memory+skill',
      origin: 'feedback',
    });

    const [, params] = recordSignalDecision.mock.calls[0];
    expect(params.decision.finalReason).toBe('shadow-unsure');
    expect(params.decision.verdicts[0].verdict).toBe('abstain');
    // A multi-target legacy route agrees when any of its targets matches.
    expect(params.decision.metadata.extra.agrees).toBe(true);
  });

  it('never throws into the caller when the model or the record fails', async () => {
    const service = new SelfEvolutionRouteService({} as never, 'user_1');

    decide.mockRejectedValueOnce(new Error('provider down'));
    await expect(service.route(candidate)).resolves.toBeUndefined();
    expect(recordSignalDecision).not.toHaveBeenCalled();

    decide.mockResolvedValueOnce(answer('skill', { skill: 0.9 }));
    recordSignalDecision.mockRejectedValueOnce(new Error('db down'));
    await expect(service.route(candidate)).resolves.toBeUndefined();
  });

  it('ignores a refused or unknown choice', async () => {
    decide.mockResolvedValue({
      answers: { target: { reason: 'no', type: 'refusal' } },
      model: 'm',
    });

    await new SelfEvolutionRouteService({} as never, 'user_1').route(candidate);

    expect(recordSignalDecision).not.toHaveBeenCalled();
  });

  it('records a decision the router acted on, next to the judge that still decided the rest', async () => {
    decide.mockResolvedValue(answer('knowledge', { knowledge: 0.93, memory: 0.05 }));
    const service = new SelfEvolutionRouteService({} as never, 'user_1');

    await service.record(await service.decide('HN 门幅 160cm'), {
      ...candidate,
      acted: 'knowledge',
      legacyTarget: 'memory',
      origin: 'feedback',
    });

    const [, params] = recordSignalDecision.mock.calls[0];
    expect(params.decision).toMatchObject({ finalReason: 'acted:knowledge', outcome: 'wake' });
    expect(params.decision.verdicts.map((verdict: { mode: string }) => verdict.mode)).toEqual([
      'enforce',
      'enforce',
    ]);
  });

  it('compares a feedback route in the lane vocabulary, where the system role is `prompt`', async () => {
    decide.mockResolvedValue(answer('system_role', { system_role: 0.8 }));
    const service = new SelfEvolutionRouteService({} as never, 'user_1');

    await service.record(await service.decide('你只回答 @ 你的消息'), {
      ...candidate,
      legacyTarget: 'prompt',
      origin: 'feedback',
    });

    expect(recordSignalDecision.mock.calls[0][1].decision.metadata.extra.agrees).toBe(true);
  });

  it('acts only on a confident choice of the asked target', () => {
    const decision = {
      latencyMs: 1,
      model: 'm',
      probabilities: {},
      probability: 0.75,
      target: 'knowledge' as const,
    };

    expect(SelfEvolutionRouteService.routesTo(decision, 'knowledge')).toBe(true);
    expect(SelfEvolutionRouteService.routesTo({ ...decision, probability: 0.6 }, 'knowledge')).toBe(
      false,
    );
    expect(SelfEvolutionRouteService.routesTo(decision, 'skill')).toBe(false);
    expect(SelfEvolutionRouteService.routesTo(undefined, 'knowledge')).toBe(false);
  });

  it('does nothing when switched off', async () => {
    process.env.AGENT_SIGNAL_ROUTE_SHADOW = '0';

    await new SelfEvolutionRouteService({} as never, 'user_1').route(candidate);

    expect(decide).not.toHaveBeenCalled();
  });
});

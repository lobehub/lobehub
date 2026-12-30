// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expertiseHits, expertiseLessons, expertiseRuns } from '@/database/schemas';
import type * as RouteModule from '@/server/services/agentSignal/services/selfEvolutionRoute';

import type { SelfIterationCompletionPayload } from '../agentSignal/services/selfIteration/completion';
import { ExpertiseIngestionService, normalizeLessonTitle } from './ingestion';

const { resolveExpertiseModelConfig } = vi.hoisted(() => ({
  resolveExpertiseModelConfig: vi.fn(),
}));
const generateObject = vi.fn();
const dueForConsolidation = vi.fn();
const consolidate = vi.fn();
const listDomainsForAgent = vi.fn();
const listLessons = vi.fn();
const listTopicActivity = vi.fn();
const routeDecide = vi.fn();
const routeRecord = vi.fn();
const appendReference = vi.fn();
const upkeepAgent = vi.fn();
const upkeepDomains = vi.fn();

vi.mock('@/server/services/agentSignal/services/selfEvolutionRoute', async (importOriginal) => {
  const actual = await importOriginal<typeof RouteModule>();
  class SelfEvolutionRouteService extends actual.SelfEvolutionRouteService {
    decide = routeDecide;
    record = routeRecord;
  }
  return { ...actual, SelfEvolutionRouteService };
});
vi.mock('@/server/services/agentSignal/services/referenceKnowledge', () => ({
  ReferenceKnowledgeService: class {
    append = appendReference;
  },
}));

vi.mock('@/database/models/agentSignal/reviewContext', () => ({
  AgentSignalReviewContextModel: class {
    listTopicActivity = listTopicActivity;
  },
}));

vi.mock('@/database/models/expertise', () => ({
  ExpertiseModel: class {
    listDomainsForAgent = listDomainsForAgent;
    listLessons = listLessons;
  },
}));
vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    generateObject = generateObject;
  },
}));
vi.mock('./upkeep', () => ({
  ExpertiseUpkeepService: class {
    upkeepAgent = upkeepAgent;
    upkeepDomains = upkeepDomains;
  },
}));
vi.mock('./modelConfig', () => ({ resolveExpertiseModelConfig }));
vi.mock('./consolidation', () => ({
  ExpertiseConsolidationService: class {
    consolidate = consolidate;
    dueForConsolidation = dueForConsolidation;
  },
}));

const completion = (selfIteration: SelfIterationCompletionPayload) => ({
  agentId: 'agent-signal-reflection',
  operationId: 'op_review_1',
  selfIteration,
});

/** The private steps `ingestCompletion` is stubbed at: reading the topic and writing the run. */
interface ServiceInternals {
  persistDomainRun: (input: unknown) => Promise<string[]>;
  readTopicTurns: (topicId: string) => Promise<unknown[]>;
}

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  routeDecide.mockReset();
  routeRecord.mockReset();
  appendReference.mockReset();
  upkeepAgent.mockReset();
  upkeepDomains.mockReset();
});

describe('ExpertiseIngestionService.ingestSelfReview', () => {
  it('ingests a topic only after its self-reflection run completes', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const ingestCompletion = vi
      .spyOn(service, 'ingestCompletion')
      .mockResolvedValue({ ingested: 1, reason: 'matched' });

    await service.ingestSelfReview(
      completion({
        artifacts: [],
        marker: {
          agentId: 'agent_1',
          kind: 'self-reflection',
          sourceId: 'reflection_1',
          topicId: 'topic_1',
        },
        mutations: [],
        userId: 'user_1',
      }),
    );

    expect(ingestCompletion).toHaveBeenCalledWith({
      agentId: 'agent_1',
      operationId: 'op_review_1',
      topicId: 'topic_1',
    });
  });

  it('ignores self-iteration modes that are not review windows', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const ingestCompletion = vi.spyOn(service, 'ingestCompletion');

    const result = await service.ingestSelfReview(
      completion({
        artifacts: [],
        marker: { agentId: 'agent_1', kind: 'memory', sourceId: 'memory_1' },
        mutations: [],
        userId: 'user_1',
      }),
    );

    expect(result).toEqual({ ingested: 0, reason: 'not-review' });
    expect(ingestCompletion).not.toHaveBeenCalled();
  });
});

describe('ExpertiseIngestionService.ingestSelfReview nightly topic quota', () => {
  const nightlyCompletion = () =>
    completion({
      artifacts: [],
      marker: {
        agentId: 'agent_1',
        kind: 'nightly-review',
        localDate: '2026-10-11',
        reviewWindowEnd: '2026-10-12T00:00:00.000Z',
        reviewWindowStart: '2026-10-11T00:00:00.000Z',
        sourceId: 'nightly_1',
      },
      mutations: [],
      userId: 'user_1',
    });

  /**
   * The nightly expertise pass shares the user's 50-topics-per-night quota with the review:
   * only admitted topics are ingested.
   */
  it('ingests only the topics the nightly topic quota admits', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const ingestCompletion = vi
      .spyOn(service, 'ingestCompletion')
      .mockResolvedValue({ ingested: 1, reason: 'matched' } as never);
    listTopicActivity.mockResolvedValue([
      { topicId: 'topic_1' },
      { topicId: 'topic_2' },
      { topicId: 'topic_3' },
    ]);
    const claimNightlyTopics = vi
      .fn()
      .mockResolvedValue({ admitted: ['topic_1'], reason: 'exhausted' });

    await service.ingestSelfReview(nightlyCompletion(), { claimNightlyTopics });

    expect(claimNightlyTopics).toHaveBeenCalledWith({
      localDate: '2026-10-11',
      topicIds: ['topic_1', 'topic_2', 'topic_3'],
      userId: 'user_1',
    });
    expect(ingestCompletion.mock.calls.map(([input]) => input.topicId)).toEqual(['topic_1']);
  });

  it("tidies the agent's lessons after the night's topics are read", async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const ingestCompletion = vi
      .spyOn(service, 'ingestCompletion')
      .mockResolvedValue({ ingested: 1, reason: 'matched' } as never);
    listTopicActivity.mockResolvedValue([{ topicId: 'topic_1' }]);
    upkeepAgent.mockResolvedValue({ merged: 2, retired: 3 });

    const result = await service.ingestSelfReview(nightlyCompletion(), {
      claimNightlyTopics: vi.fn().mockResolvedValue({ admitted: ['topic_1'] }),
    });

    expect(upkeepAgent).toHaveBeenCalledWith('agent_1');
    expect(ingestCompletion.mock.invocationCallOrder[0]).toBeLessThan(
      upkeepAgent.mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({ ingested: 1, upkeep: { merged: 2, retired: 3 } });
  });

  it('does not meter self-reflection ingestion', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service, 'ingestCompletion').mockResolvedValue({ ingested: 1 } as never);
    const claimNightlyTopics = vi.fn();

    await service.ingestSelfReview(
      completion({
        artifacts: [],
        marker: { agentId: 'agent_1', kind: 'self-reflection', sourceId: 'r', topicId: 'topic_1' },
        mutations: [],
        userId: 'user_1',
      }),
      { claimNightlyTopics },
    );

    expect(claimNightlyTopics).not.toHaveBeenCalled();
    expect(service.ingestCompletion).toHaveBeenCalledOnce();
  });
});

describe('ExpertiseIngestionService historical ingestion', () => {
  it('uses a stable topic key instead of inventing an operation id', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const ingestCompletion = vi
      .spyOn(service, 'ingestCompletion')
      .mockResolvedValue({ ingested: 1, reason: 'matched' });

    await service.ingestHistoricalTopic('agent_1', 'topic_1');

    expect(ingestCompletion).toHaveBeenCalledWith({
      agentId: 'agent_1',
      ingestionKey: 'historical-v1:topic_1',
      topicId: 'topic_1',
    });
  });

  it('processes old topics sequentially to bound model concurrency', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service, 'listHistoricalTopics').mockResolvedValue([
      { topicId: 'topic_1' },
      { topicId: 'topic_2' },
    ] as never);
    const ingest = vi
      .spyOn(service, 'ingestHistoricalTopic')
      .mockResolvedValueOnce({ ingested: 1, reason: 'matched' })
      .mockResolvedValueOnce({ ingested: 0, reason: 'no-match' });

    await expect(service.ingestHistory('agent_1')).resolves.toEqual({ ingested: 1, scanned: 2 });
    expect(ingest.mock.calls).toEqual([
      ['agent_1', 'topic_1'],
      ['agent_1', 'topic_2'],
    ]);
  });

  it('finishes a topic as a skip when the provider account refuses', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    // The raw OpenAI SDK error xAI throws when the account has no credits: no runtime errorType.
    const outOfCredits = Object.assign(
      new Error('403 "You have run out of credits or need a Grok subscription."'),
      { status: 403 },
    );
    vi.spyOn(service, 'ingestCompletion').mockRejectedValue(outOfCredits);

    await expect(service.ingestHistoricalTopic('agent_1', 'topic_1')).resolves.toEqual({
      ingested: 0,
      reason: 'provider-account-error',
    });
  });

  it('treats a wrapped runtime quota error as a provider account refusal', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service, 'ingestCompletion').mockRejectedValue({ errorType: 'InsufficientQuota' });

    await expect(service.ingestHistoricalTopic('agent_1', 'topic_1')).resolves.toEqual({
      ingested: 0,
      reason: 'provider-account-error',
    });
  });

  it('still throws transient provider failures so the workflow retries them', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    const overloaded = Object.assign(new Error('503 overloaded'), { status: 503 });
    vi.spyOn(service, 'ingestCompletion').mockRejectedValue(overloaded);

    await expect(service.ingestHistoricalTopic('agent_1', 'topic_1')).rejects.toBe(overloaded);
  });

  it('stops the local backfill once the provider account refuses', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service, 'listHistoricalTopics').mockResolvedValue([
      { topicId: 'topic_1' },
      { topicId: 'topic_2' },
      { topicId: 'topic_3' },
    ] as never);
    const ingest = vi
      .spyOn(service, 'ingestHistoricalTopic')
      .mockResolvedValue({ ingested: 0, reason: 'provider-account-error' });

    await expect(service.ingestHistory('agent_1')).resolves.toEqual({ ingested: 0, scanned: 1 });
    expect(ingest).toHaveBeenCalledTimes(1);
  });
});

describe('ExpertiseIngestionService.ingestCompletion', () => {
  it('records expertise ingestion under its own tracing scenario', async () => {
    listDomainsForAgent.mockResolvedValue([
      {
        domain: {
          canonEntries: [],
          domainFilter: 'Production incidents',
          id: 'domain_1',
          layers: [],
          outOfScope: 'Unrelated conversations',
          title: 'Incident response',
        },
      },
    ] as never);
    listLessons.mockResolvedValue([]);
    resolveExpertiseModelConfig.mockResolvedValue({
      model: 'service-model',
      provider: 'service-provider',
    });
    generateObject.mockResolvedValue({ domains: [] });
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service as unknown as ServiceInternals, 'readTopicTurns').mockResolvedValue([]);

    await service.ingestCompletion({
      agentId: 'agent_1',
      serializedContext: '[user] Investigate the incident.',
      topicId: 'topic_1',
    });

    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'service-model',
        provider: 'service-provider',
      }),
      expect.objectContaining({
        tracing: expect.objectContaining({
          promptVersion: 'v4',
          scenario: 'expertise_topic_ingestion',
        }),
      }),
    );
  });

  const gatedTopic = async (observations: Record<string, unknown>[]) => {
    listDomainsForAgent.mockResolvedValue([
      {
        domain: {
          canonEntries: [],
          domainFilter: 'Delivery work',
          id: 'domain_1',
          layers: [],
          outOfScope: '',
          title: 'Delivery',
        },
      },
    ] as never);
    listLessons.mockResolvedValue([]);
    resolveExpertiseModelConfig.mockResolvedValue({});
    generateObject.mockResolvedValue({
      domains: [{ domainId: 'domain_1', matches: true, observations }],
    });
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    vi.spyOn(service as unknown as ServiceInternals, 'readTopicTurns').mockResolvedValue([
      { content: '测算单据成本', id: 'u1', role: 'user' },
      { content: '成本 12 元', id: 'a1', role: 'assistant' },
      { content: '错了，运费没算进去', id: 'u2', role: 'user' },
      { content: '已修正', id: 'a2', role: 'assistant' },
      { content: '做主图', id: 'u3', role: 'user' },
      { content: '图像生成因连续安全拦截被暂停', failed: true, id: 't3', role: 'tool' },
      { content: '怎么又不行', id: 'u4', role: 'user' },
    ]);
    const persist = vi
      .spyOn(service as unknown as ServiceInternals, 'persistDomainRun')
      .mockResolvedValue([]);
    const result = await service.ingestCompletion({
      agentId: 'agent_1',
      serializedContext: '[user] 测算单据成本',
      topicId: 'topic_1',
    });
    return { persist, result };
  };

  const topicObservation = (overrides: Record<string, unknown>) => ({
    attachBasis: '',
    example: 'evidence',
    existingLessonCode: null,
    layer: null,
    outcome: 'pass',
    quote: '',
    reasoning: 'why',
    title: 'rule',
    ...overrides,
  });

  it('records a correction as a violation even when the model calls it a pass', async () => {
    const { persist } = await gatedTopic([topicObservation({ quote: '运费没算进去' })]);

    const [{ observations }] = persist.mock.calls[0] as unknown as [
      { observations: Record<string, unknown>[] },
    ];
    expect(observations).toEqual([
      expect.objectContaining({ correctionKey: 'u2', outcome: 'violation', sourceMessageId: 'u2' }),
    ]);
  });

  const routedTo = (target: string, probability = 0.9) => ({
    latencyMs: 1,
    model: 'jev',
    probabilities: { [target]: probability },
    probability,
    target,
  });

  it('sends reference data to the reference document instead of storing it as a lesson', async () => {
    routeDecide
      .mockReset()
      .mockImplementation(async (text: string) =>
        text.startsWith('HN') ? routedTo('knowledge') : routedTo('skill'),
      );
    routeRecord.mockReset();
    appendReference.mockReset().mockResolvedValue(1);

    const { persist } = await gatedTopic([
      topicObservation({ quote: '运费没算进去', reasoning: '成本核算', title: '成本要含运费' }),
      topicObservation({ reasoning: '工厂资料', title: 'HN 工厂门幅 160cm，20 元一米' }),
    ]);

    expect(appendReference).toHaveBeenCalledWith('agent_1', [
      { date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), text: 'HN 工厂门幅 160cm，20 元一米' },
    ]);
    // A procedure is still stored: only the route is recorded for it.
    const [{ observations }] = persist.mock.calls[0] as unknown as [
      { observations: { title: string }[] },
    ];
    expect(observations.map((item) => item.title)).toEqual(['成本要含运费']);
    expect(routeRecord.mock.calls.map(([, input]) => [input.acted, input.externalId])).toEqual([
      [undefined, 'expertise:topic:topic_1:operation:undefined:domain_1:0'],
      ['knowledge', 'expertise:topic:topic_1:operation:undefined:domain_1:1'],
    ]);
    // Decisions are written after the run they rest on.
    expect(persist.mock.invocationCallOrder[0]).toBeLessThan(
      routeRecord.mock.invocationCallOrder[0],
    );
  });

  it('keeps reference data as a lesson when the router is unsure or the document write fails', async () => {
    routeDecide.mockReset().mockResolvedValueOnce(routedTo('knowledge', 0.55));
    appendReference.mockReset();
    let { persist } = await gatedTopic([topicObservation({ title: 'HN 门幅 160cm' })]);
    expect(appendReference).not.toHaveBeenCalled();
    expect(persist).toHaveBeenCalledTimes(1);

    routeDecide.mockReset().mockResolvedValue(routedTo('knowledge'));
    appendReference.mockReset().mockRejectedValue(new Error('db down'));
    ({ persist } = await gatedTopic([topicObservation({ title: 'HN 门幅 160cm' })]));
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('stores no run when everything the domain saw was reference data', async () => {
    routeDecide.mockReset().mockResolvedValue(routedTo('knowledge'));
    appendReference.mockReset().mockResolvedValue(1);
    routeRecord.mockReset();

    const { persist } = await gatedTopic([topicObservation({ title: 'HN 门幅 160cm' })]);

    expect(persist).not.toHaveBeenCalled();
    expect(routeRecord).toHaveBeenCalledTimes(1);
  });

  it('learns nothing from a complaint about a failed tool turn', async () => {
    const { persist, result } = await gatedTopic([
      topicObservation({
        outcome: 'violation',
        quote: '怎么又不行',
        title: '对外交付前需负责人确认',
      }),
    ]);

    expect(persist).not.toHaveBeenCalled();
    expect(result).toEqual({ ingested: 0, reason: 'no-match' });
  });

  it('does not attach to a listed lesson without a stated basis', async () => {
    const { persist } = await gatedTopic([
      topicObservation({ existingLessonCode: 'P-01', quote: '成本 12 元' }),
      topicObservation({
        attachBasis: '成本必须列出运费',
        existingLessonCode: 'P-02',
        quote: '成本 12 元',
      }),
    ]);

    const [{ observations }] = persist.mock.calls[0] as unknown as [
      { observations: Record<string, unknown>[] },
    ];
    expect(observations.map((item) => item.existingLessonCode)).toEqual([null, 'P-02']);
  });
});

interface TxFake {
  inserted: Map<unknown, Record<string, unknown>[]>;
  tx: unknown;
  updates: Record<string, unknown>[];
}

/**
 * A boundary fake for the persist transaction. `selects` is consumed in call order:
 * domain lock, existing run, max run index, persisted lessons, status counts, layer counts.
 */
const createTx = (persistedLessons: Record<string, unknown>[]): TxFake => {
  const inserted = new Map<unknown, Record<string, unknown>[]>();
  const updates: Record<string, unknown>[] = [];
  const selects = [
    [],
    [],
    [{ value: 0 }],
    persistedLessons,
    [{ active: 1, compiled: 0, retired: 0 }],
    [],
  ];
  let selectIndex = 0;
  const selectChain = () => {
    const result = selects[selectIndex++];
    const chain = {
      from: () => chain,
      for: () => chain,
      groupBy: () => chain,
      limit: () => chain,
      orderBy: () => chain,
      // Drizzle query builders are awaitable thenables; mirror that contract in this boundary fake.
      // eslint-disable-next-line unicorn/no-thenable
      then: (resolve: (value: unknown) => void) => resolve(result),
      where: () => chain,
    };
    return chain;
  };

  return {
    inserted,
    tx: {
      insert: (table: unknown) => ({
        // Drizzle accepts one row or many; hit writes fan out, so flatten both into one list.
        values: async (value: Record<string, unknown> | Record<string, unknown>[]) => {
          const rows = Array.isArray(value) ? value : [value];
          inserted.set(table, [...(inserted.get(table) ?? []), ...rows]);
        },
      }),
      select: selectChain,
      update: () => ({
        set: (value: Record<string, unknown>) => ({
          where: async () => {
            updates.push(value);
          },
        }),
      }),
    },
    updates,
  };
};

const observation = (overrides: Record<string, unknown> = {}) => ({
  example: 'Observed evidence',
  existingLessonCode: null,
  layer: null,
  outcome: 'pass' as const,
  reasoning: 'Evidence supports the rule',
  title: 'Ground the conclusion in evidence',
  ...overrides,
});

const persistRun = async (
  fake: TxFake,
  observations: ReturnType<typeof observation>[],
): Promise<string[]> => {
  const service = new ExpertiseIngestionService(
    {
      transaction: async (callback: (value: unknown) => Promise<void>) => callback(fake.tx),
    } as never,
    'user_1',
  );
  return service['persistDomainRun']({
    domain: { id: 'domain_1' },
    observations: observations as never,
    run: {
      actorId: 'agent_1',
      actorType: 'agent',
      hadHumanInLoop: false,
      operationId: 'operation_1',
      reflectionKey: 'topic:topic_1:operation:operation_1',
      subjectId: 'topic_1',
      subjectType: 'topic',
    },
  });
};

describe('normalizeLessonTitle', () => {
  it('ignores the whitespace and case the model rewrites between runs', () => {
    expect(normalizeLessonTitle('  Separate the Runtime  plane ')).toBe(
      normalizeLessonTitle('separate the runtime plane'),
    );
  });

  it('keeps punctuation, which is what separates a rule from its negation', () => {
    expect(normalizeLessonTitle('Retry on timeout')).not.toBe(
      normalizeLessonTitle('Retry on timeout, never on 4xx'),
    );
  });
});

describe('ExpertiseIngestionService.persistDomainRun', () => {
  it('uses the persisted run id for the lesson hit', async () => {
    const fake = createTx([]);
    await persistRun(fake, [observation()]);

    const run = fake.inserted.get(expertiseRuns)?.[0];
    const hit = fake.inserted.get(expertiseHits)?.[0];
    expect(run?.id).toMatch(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
    expect(hit?.runId).toBe(run?.id);
  });

  it('writes one hit per rejection a standard was distilled from', async () => {
    const fake = createTx([]);
    await persistRun(fake, [
      observation({
        outcome: 'violation',
        sourceCheckResultIds: ['check_a', 'check_b', 'check_c'],
      }),
    ]);

    // hitCount has to read as "violated three times", not "analysed once", or the frequency
    // the standards list ranks by is a count of analysis passes.
    const hits = fake.inserted.get(expertiseHits) ?? [];
    expect(hits).toHaveLength(3);
    expect(hits.map((hit) => hit.sourceCheckResultId)).toEqual(['check_a', 'check_b', 'check_c']);
    expect(fake.inserted.get(expertiseLessons)?.[0].hitCount).toBe(3);
    expect(fake.inserted.get(expertiseLessons)?.[0].exampleCount).toBe(1);
  });

  it('counts a rejection once when the model cites its label twice', async () => {
    const fake = createTx([]);
    await persistRun(fake, [
      observation({
        outcome: 'violation',
        sourceCheckResultIds: ['check_a', 'check_a', 'check_b'],
      }),
    ]);

    // hitCount ranks the standards list and decides core-versus-niche, so a label the model
    // repeated must not make one rejection look like two.
    const hits = fake.inserted.get(expertiseHits) ?? [];
    expect(hits.map((hit) => hit.sourceCheckResultId)).toEqual(['check_a', 'check_b']);
    expect(fake.inserted.get(expertiseLessons)?.[0].hitCount).toBe(2);
  });

  it('stores what a standard rests on as columns, not as prose in its body', async () => {
    const fake = createTx([]);
    await persistRun(fake, [
      observation({
        reasonKind: 'taste',
        reasonSource: 'inferred',
        reasoning: '属主不接受多余分割线',
      }),
    ]);

    const lesson = fake.inserted.get(expertiseLessons)?.[0];
    // The compile step refuses to compile taste, and it cannot do that by matching a phrase: the
    // body is written in whatever language the reviewer used.
    expect(lesson).toMatchObject({ reasonKind: 'taste', reasonSource: 'inferred' });
    expect(
      (lesson?.sections as { body: string; key: string }[]).find((s) => s.key === 'why'),
    ).toEqual({ body: '属主不接受多余分割线', key: 'why' });
  });

  it('keeps the limits section only when the model stated one', async () => {
    const withLimits = createTx([]);
    await persistRun(withLimits, [observation({ limits: 'Not inside chart internals' })]);
    expect(withLimits.inserted.get(expertiseLessons)?.[0].sections).toContainEqual({
      body: 'Not inside chart internals',
      key: 'limits',
    });

    const withoutLimits = createTx([]);
    await persistRun(withoutLimits, [observation({ limits: '   ' })]);
    expect(
      (withoutLimits.inserted.get(expertiseLessons)?.[0].sections as { key: string }[]).map(
        (section) => section.key,
      ),
    ).toEqual(['rule', 'why', 'how']);
  });

  it('attaches by code when the model returns a real lesson code', async () => {
    const fake = createTx([
      { code: 'P-07', id: 'lesson_7', status: 'active', title: 'Separate the runtime plane' },
    ]);
    await persistRun(fake, [observation({ existingLessonCode: 'P-07', title: 'Something else' })]);

    expect(fake.inserted.get(expertiseLessons)).toBeUndefined();
    expect(fake.inserted.get(expertiseHits)?.[0].lessonId).toBe('lesson_7');
  });

  it('falls back to the title when the model fills the code field with a source snippet', async () => {
    const fake = createTx([
      { code: 'P-07', id: 'lesson_7', status: 'active', title: 'Separate the runtime plane' },
    ]);
    await persistRun(fake, [
      observation({
        existingLessonCode: "if kwargs.get('device_type') == 'mps':\n...",
        title: 'Separate the Runtime Plane',
      }),
    ]);

    expect(fake.inserted.get(expertiseLessons)).toBeUndefined();
    expect(fake.inserted.get(expertiseHits)?.[0].lessonId).toBe('lesson_7');
  });

  it('does not resurrect a lesson the user retired', async () => {
    const fake = createTx([
      { code: 'P-07', id: 'lesson_7', status: 'retired', title: 'Separate the runtime plane' },
    ]);
    await persistRun(fake, [
      observation({ existingLessonCode: 'P-07', title: 'Separate the runtime plane' }),
    ]);

    const lesson = fake.inserted.get(expertiseLessons)?.[0];
    expect(lesson?.title).toBe('Separate the runtime plane');
    // P-07 is taken even while retired, so the new row has to claim the next number.
    expect(lesson?.code).toBe('P-08');
  });

  it('counts a merged lesson learned again on the one it was folded into', async () => {
    const fake = createTx([
      { code: 'P-07', id: 'lesson_7', status: 'active', title: 'Keep the planes apart' },
      {
        code: 'P-09',
        id: 'lesson_9',
        rejectedReason: 'merged-into:lesson_7',
        status: 'retired',
        title: 'Separate the runtime plane',
      },
    ]);
    await persistRun(fake, [observation({ title: 'Separate the runtime plane' })]);

    expect(fake.inserted.get(expertiseLessons)).toBeUndefined();
    expect(fake.inserted.get(expertiseHits)?.[0].lessonId).toBe('lesson_7');
  });

  it('links a conversation hit to the message it was read from', async () => {
    const fake = createTx([]);
    await persistRun(fake, [observation({ sourceMessageId: 'msg_2' })]);

    expect(fake.inserted.get(expertiseHits)?.[0].sourceMessageId).toBe('msg_2');
  });

  it('marks a new standard the model could not lift above one delivery as a one-off', async () => {
    const fake = createTx([]);
    await persistRun(fake, [observation({ specificity: 'one-off' })]);

    expect(fake.inserted.get(expertiseLessons)?.[0].specificity).toBe('one-off');
  });

  it('lifts the one-off mark once another round attaches to the standard', async () => {
    const fake = createTx([
      { code: 'P-07', id: 'lesson_7', status: 'active', title: 'Separate the runtime plane' },
    ]);
    await persistRun(fake, [observation({ existingLessonCode: 'P-07' })]);

    // Recurring in a second round is exactly what a one-off does not do.
    const lessonUpdate = fake.updates.find((update) => 'hitCount' in update);
    expect(lessonUpdate).toHaveProperty('specificity');
  });

  it('opens at most one new standard per correction and pools the rest as examples', async () => {
    const fake = createTx([]);
    await persistRun(fake, [
      observation({ correctionKey: 'u2', outcome: 'violation', title: 'Count freight in cost' }),
      observation({ correctionKey: 'u2', outcome: 'violation', title: 'Restate the cost steps' }),
      observation({ correctionKey: 'u5', outcome: 'violation', title: 'Center the print' }),
    ]);

    expect(fake.inserted.get(expertiseLessons)?.map((lesson) => lesson.title)).toEqual([
      'Count freight in cost',
      'Center the print',
    ]);
    expect(fake.inserted.get(expertiseHits)).toHaveLength(3);
    const runUpdate = fake.updates.find((update) => 'newCount' in update);
    expect(runUpdate).toMatchObject({ instanceCount: 1, newCount: 2 });
  });

  it('collapses observations that restate the same rule inside one run', async () => {
    const fake = createTx([]);
    await persistRun(fake, [
      observation({ title: 'Separate the runtime plane' }),
      observation({ example: 'Second sighting', title: 'Separate the  runtime plane' }),
    ]);

    expect(fake.inserted.get(expertiseLessons)).toHaveLength(1);
    expect(fake.inserted.get(expertiseHits)).toHaveLength(2);
    const runUpdate = fake.updates.find((update) => 'newCount' in update);
    expect(runUpdate).toMatchObject({ instanceCount: 1, newCount: 1 });
  });
});

describe('ExpertiseIngestionService.consolidateTouched', () => {
  it('reports every standard a round touched, whether it was created or attached to', async () => {
    const fake = createTx([
      { code: 'P-01', id: 'lesson_existing', status: 'active', title: '既有标准' },
    ]);

    const touched = await persistRun(fake, [
      observation({ existingLessonCode: 'P-01' }),
      observation({ title: '一条新的标准' }),
    ]);

    // The attached lesson is the one consolidation exists for, so it must survive the round even
    // though nothing about it was inserted.
    expect(touched).toContain('lesson_existing');
    expect(touched).toHaveLength(2);
  });

  it('keeps a recorded round when restating one of its standards fails', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');
    dueForConsolidation.mockResolvedValue(['lesson_1', 'lesson_2']);
    consolidate
      .mockRejectedValueOnce(new Error('provider down'))
      .mockResolvedValueOnce({ generalized: true, lessonId: 'lesson_2', note: '' });

    const results = await service['consolidateTouched']('domain_1', ['lesson_1', 'lesson_2']);

    // The rejections are already committed; a failed rewrite leaves that standard worded as it
    // was, which is exactly the state before this pass existed.
    expect(consolidate).toHaveBeenCalledTimes(2);
    expect(results).toEqual([{ generalized: true, lessonId: 'lesson_2', note: '' }]);
  });

  it('does not reach for the model when a round touched nothing', async () => {
    const service = new ExpertiseIngestionService({} as never, 'user_1');

    await expect(service['consolidateTouched']('domain_1', [])).resolves.toEqual([]);
    expect(dueForConsolidation).not.toHaveBeenCalled();
  });
});

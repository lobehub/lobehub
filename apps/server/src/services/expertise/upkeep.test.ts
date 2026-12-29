// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  agents,
  expertiseBindings,
  expertiseDomains,
  expertiseLessons,
  expertiseRuns,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { ExpertiseUpkeepService, planMerges } from './upkeep';

const generateObject = vi.hoisted(() => vi.fn());
const passes = vi.hoisted(() => ({
  available: true,
  at: new Map<string, Date>(),
}));

vi.mock('@/server/services/aiGeneration', () => ({
  AiGenerationService: class {
    generateObject = generateObject;
  },
}));
vi.mock('./modelConfig', () => ({
  resolveExpertiseModelConfig: vi.fn().mockResolvedValue({ model: 'm', provider: 'p' }),
}));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    agentSignal: {
      getLessonMergePass: async (id: string) =>
        passes.available ? (passes.at.get(id) ?? null) : undefined,
      setLessonMergePass: async (id: string, at: Date) => void passes.at.set(id, at),
    },
  },
}));

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'expertise-upkeep-service-user';
const domainId = 'upkeep-domain';
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);

const service = () => new ExpertiseUpkeepService(serverDB, userId);

/** One set as the model returns it; a leading `~` marks a lesson it judged not fully covered. */
const group = (keep: string, ...codes: string[]) => ({
  duplicates: codes.map((code) => ({
    code: code.replace('~', ''),
    instruction: 'x',
    nothingLost: !code.startsWith('~'),
  })),
  keep,
  sameJudgment: 'x',
});

const seedLesson = async (
  code: string,
  overrides: Partial<typeof expertiseLessons.$inferInsert> = {},
) => {
  const [lesson] = await serverDB
    .insert(expertiseLessons)
    .values({
      code,
      createdAt: daysAgo(2),
      domainId,
      polarity: 'rule',
      sections: [
        { body: code, key: 'rule' },
        { body: `why ${code}`, key: 'why' },
      ],
      title: code,
      ...overrides,
    })
    .returning();
  return lesson;
};

const activeCodes = async () =>
  (
    await serverDB
      .select({ code: expertiseLessons.code })
      .from(expertiseLessons)
      .where(eq(expertiseLessons.status, 'active'))
  )
    .map(({ code }) => code)
    .sort();

beforeEach(async () => {
  generateObject.mockReset().mockResolvedValue({ groups: [] });
  passes.available = true;
  passes.at.clear();
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(agents).values({ id: 'upkeep-agent', userId });
  await serverDB.insert(expertiseDomains).values({
    anchorChosenAt: new Date(),
    domainFilter: 'f',
    id: domainId,
    slug: domainId,
    title: 'Delivery',
    userId,
  });
  await serverDB.insert(expertiseBindings).values({ agentId: 'upkeep-agent', domainId });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
});

describe('planMerges', () => {
  const lessons = ['P-01', 'P-02', 'P-03', 'P-04'].map((code) => ({
    code,
    id: `id-${code}`,
    limits: null as string | null,
  }));
  const plan = (
    groups: ReturnType<typeof group>[],
    kept: string[] = [],
    listed = lessons,
    second?: ReturnType<typeof group>[],
  ) =>
    // The second reading agrees unless a test says otherwise.
    planMerges(groups, second ?? groups, listed, new Set(kept.map((code) => `id-${code}`))).map(
      ({ fromId, intoId }) => `${fromId.slice(3)}>${intoId.slice(3)}`,
    );

  it('folds only the repeats that lose nothing', () => {
    expect(plan([group('P-01', 'P-02', '~P-03')])).toEqual(['P-02>P-01']);
    expect(plan([group('P-01', '~P-02')])).toEqual([]);
  });

  it("leaves the user's own lesson beside the one that covers it, and never folds into it", () => {
    // Only P-01 was checked to cover the others; P-03 may be the narrower one.
    expect(plan([group('P-01', 'P-02', 'P-03')], ['P-03'])).toEqual(['P-02>P-01']);
    expect(plan([group('P-01', 'P-02')], ['P-02'])).toEqual([]);
    expect(plan([group('P-01', 'P-02')], ['P-01'])).toEqual(['P-02>P-01']);
  });

  it('keeps lessons that stop in different places apart, whichever the model keeps', () => {
    const bounded = (limits: Record<string, string>) =>
      lessons.map((lesson) => ({ ...lesson, limits: limits[lesson.code] ?? null }));
    const groups = [group('P-01', 'P-02', 'P-03')];
    expect(plan(groups, [], bounded({ 'P-01': 'not drafts' }))).toEqual([]);
    expect(plan(groups, [], bounded({ 'P-02': 'not drafts' }))).toEqual(['P-03>P-01']);
    expect(plan(groups, [], bounded({ 'P-01': 'a', 'P-02': 'a', 'P-03': 'b' }))).toEqual([
      'P-02>P-01',
    ]);
  });

  it('folds only the pairs a second reading names too', () => {
    const groups = [group('P-01', 'P-02', 'P-03')];
    // Which of the two it would keep does not matter; the first reading's direction is used.
    expect(plan(groups, [], lessons, [group('P-02', 'P-01', 'P-04')])).toEqual(['P-02>P-01']);
    expect(plan(groups, [], lessons, [group('P-01', '~P-02', '~P-03')])).toEqual([]);
    expect(plan(groups, [], lessons, [])).toEqual([]);
  });

  it('ignores codes it did not list and codes used twice', () => {
    expect(plan([group('P-99', 'P-01', 'P-02')])).toEqual([]);
    expect(plan([group('P-01', 'P-98', ' P-02 ', 'P-01')])).toEqual(['P-02>P-01']);
    expect(
      plan([group('P-01', 'P-02'), group('P-03', 'P-02', 'P-04'), group('P-02', 'P-04')]),
    ).toEqual(['P-02>P-01', 'P-04>P-03']);
  });

  it('refuses a set too large to be one judgment', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      code: `L-${i}`,
      id: `l-${i}`,
      limits: null,
    }));
    const theme = [group('L-0', ...many.slice(1).map(({ code }) => code))];
    expect(planMerges(theme, theme, many, new Set())).toEqual([]);
    // Nor does a second reading that swept in the whole theme confirm one pair of it.
    expect(planMerges([group('L-0', 'L-1')], theme, many, new Set())).toEqual([]);
  });
});

describe('ExpertiseUpkeepService', () => {
  it("folds repeats in the agent's domains and archives what went unused", async () => {
    const kept = await seedLesson('P-01', { hitCount: 1 });
    const repeat = await seedLesson('P-02', { hitCount: 2 });
    await seedLesson('P-03', { createdAt: daysAgo(200), lastHitAt: daysAgo(100) });
    await serverDB.insert(expertiseRuns).values(
      Array.from({ length: 10 }, (_, i) => ({
        actorId: 'upkeep-agent',
        actorType: 'agent' as const,
        domainId,
        runIndex: i + 1,
        startedAt: daysAgo(1),
        subjectId: `t${i}`,
        subjectType: 'topic' as const,
      })),
    );
    generateObject.mockResolvedValue({ groups: [group('P-01', 'P-02')] });

    expect(await service().upkeepAgent('upkeep-agent')).toEqual({ merged: 1, retired: 1 });

    expect(await activeCodes()).toEqual(['P-01']);
    const [into] = await serverDB
      .select()
      .from(expertiseLessons)
      .where(eq(expertiseLessons.id, kept.id));
    expect(into).toMatchObject({ generalizedFromIds: [repeat.id], hitCount: 3 });
    // The list as the model sees it, with the reason each lesson was learned for.
    expect(generateObject.mock.calls[0][0].messages[1].content).toContain(
      '{"code":"P-02","title":"P-02","why":"why P-02"}',
    );
  });

  it('shows the model what each lesson applies to and where it stops', async () => {
    await seedLesson('P-01', {
      sections: [
        { body: 'P-01\n\n适用对象：GET requests', key: 'rule' },
        { body: 'Not after a partial write', key: 'limits' },
      ],
    });
    await seedLesson('P-02');
    // Too long to show whole, so it is not compared at all.
    await seedLesson('P-03', { sections: [{ body: 'x'.repeat(601), key: 'rule' }] });

    await service().upkeepDomains([domainId]);

    const { content } = generateObject.mock.calls[0][0].messages[1];
    expect(content).toContain(
      '{"code":"P-01","title":"P-01","rule":"适用对象：GET requests","limits":"Not after a partial write"}',
    );
    expect(content).not.toContain('P-03');
  });

  it('leaves alone a repeat only one of the two readings found', async () => {
    await seedLesson('P-01');
    await seedLesson('P-02');
    generateObject.mockResolvedValueOnce({ groups: [group('P-01', 'P-02')] });

    expect(await service().upkeepDomains([domainId])).toEqual({ merged: 0, retired: 0 });
    expect(generateObject).toHaveBeenCalledTimes(2);
    expect(await activeCodes()).toEqual(['P-01', 'P-02']);
    expect(passes.at.has(domainId)).toBe(true);
  });

  it('asks the model again only once a night, and only after something new was learned', async () => {
    await seedLesson('P-01');
    await seedLesson('P-02');
    await service().upkeepDomains([domainId, domainId]);
    await service().upkeepDomains([domainId]);
    expect(generateObject).toHaveBeenCalledTimes(1);

    // The next night, with nothing new.
    passes.at.set(domainId, daysAgo(1));
    await service().upkeepDomains([domainId]);
    expect(generateObject).toHaveBeenCalledTimes(1);

    await seedLesson('P-03', { createdAt: new Date() });
    await service().upkeepDomains([domainId]);
    expect(generateObject).toHaveBeenCalledTimes(2);
  });

  it('makes no model call when nothing could record it', async () => {
    await seedLesson('P-01');
    await seedLesson('P-02');
    passes.available = false;

    expect(await service().upkeepDomains([domainId])).toEqual({ merged: 0, retired: 0 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('does not fail the practice it follows, and tries again the next time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await seedLesson('P-01');
    await seedLesson('P-02');
    generateObject.mockRejectedValueOnce(new Error('quota'));

    expect(await service().upkeepDomains([domainId])).toEqual({ merged: 0, retired: 0 });
    expect(passes.at.has(domainId)).toBe(false);
    expect(await activeCodes()).toEqual(['P-01', 'P-02']);
  });
});

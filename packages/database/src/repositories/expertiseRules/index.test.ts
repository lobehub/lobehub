// @vitest-environment node
import { asc, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { ExpertiseModel } from '../../models/expertise';
import {
  expertiseDomains,
  expertiseHits,
  expertiseLessonRevisions,
  expertiseLessons,
  expertiseRuns,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { ExpertiseRuleRepository } from './index';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'expertise-restore-user';
const otherUserId = 'expertise-restore-other';
const domainId = 'expertise-restore-domain';
const secondDomainId = 'expertise-restore-domain-2';
const foreignDomainId = 'expertise-restore-foreign';

const repository = () => new ExpertiseRuleRepository(serverDB, userId);

const seedLesson = async (
  code: string,
  overrides: Partial<typeof expertiseLessons.$inferInsert> = {},
) => {
  const [lesson] = await serverDB
    .insert(expertiseLessons)
    .values({
      code,
      domainId,
      polarity: 'rule',
      sections: [{ body: code, key: 'rule' }],
      title: code,
      ...overrides,
    })
    .returning();
  return lesson;
};

/** One practice run that hit each of `lessonIds` once. */
const seedRun = async (runIndex: number, lessonIds: string[]) => {
  const [run] = await serverDB
    .insert(expertiseRuns)
    .values({
      actorId: 'agent-1',
      actorType: 'agent',
      domainId,
      runIndex,
      subjectId: `topic-${runIndex}`,
      subjectType: 'topic',
    })
    .returning();
  await serverDB.insert(expertiseHits).values(
    lessonIds.map((lessonId) => ({
      domainId,
      lessonId,
      outcome: 'pass' as const,
      runId: run.id,
    })),
  );
};

const readLesson = async (id: string) => {
  const [row] = await serverDB.select().from(expertiseLessons).where(eq(expertiseLessons.id, id));
  return row;
};

const readRevisions = (lessonId: string) =>
  serverDB
    .select({
      changedBy: expertiseLessonRevisions.changedBy,
      changedByUserId: expertiseLessonRevisions.changedByUserId,
      kind: expertiseLessonRevisions.kind,
      revision: expertiseLessonRevisions.revision,
    })
    .from(expertiseLessonRevisions)
    .where(eq(expertiseLessonRevisions.lessonId, lessonId))
    .orderBy(asc(expertiseLessonRevisions.revision));

const cleanup = () => serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(expertiseDomains).values(
    [
      { id: domainId, userId },
      { id: secondDomainId, userId },
      { id: foreignDomainId, userId: otherUserId },
    ].map((domain) => ({
      ...domain,
      anchorChosenAt: new Date(),
      domainFilter: domain.id,
      slug: domain.id,
      title: domain.id,
    })),
  );
});

afterEach(cleanup);

describe('ExpertiseRuleRepository.mergeRules', () => {
  it('says the system did it when the nightly upkeep merges', async () => {
    const into = await seedLesson('P-01');
    const from = await seedLesson('P-02');

    await repository().mergeRules(from.id, into.id, { changedBy: 'system' });

    expect(await readRevisions(into.id)).toEqual([
      { changedBy: 'system', changedByUserId: null, kind: 'generalize', revision: 2 },
    ]);
  });
});

describe('ExpertiseRuleRepository.restoreRule', () => {
  it('brings an archived rule back and records that the user wanted it', async () => {
    const lesson = await seedLesson('P-01', {
      rejectedReason: 'unused',
      retiredAt: new Date(),
      status: 'retired',
    });

    expect(await repository().restoreRule(lesson.id)).toEqual({ id: lesson.id });

    expect(await readLesson(lesson.id)).toMatchObject({
      currentRevision: 2,
      rejectedReason: null,
      retiredAt: null,
      status: 'active',
    });
    expect(await readRevisions(lesson.id)).toEqual([
      { changedBy: 'user', changedByUserId: userId, kind: 'restored', revision: 2 },
    ]);
    // Which is what keeps the next night from archiving or folding it again.
    const model = new ExpertiseModel(serverDB, userId);
    expect(await model.listProtectedLessonIds(domainId)).toEqual([lesson.id]);
  });

  it('takes a merged rule out of its target, and both read as they did before', async () => {
    const into = await seedLesson('P-01', { exampleCount: 1, hitCount: 2, hitRunCount: 2 });
    const from = await seedLesson('P-02', { exampleCount: 3, falsePositiveCount: 1, hitCount: 2 });
    await seedRun(1, [into.id, from.id]);
    await seedRun(2, [into.id]);
    await seedRun(3, [from.id]);

    await repository().mergeRules(from.id, into.id, { changedBy: 'system' });
    expect(await readLesson(into.id)).toMatchObject({
      exampleCount: 4,
      falsePositiveCount: 1,
      generalizedFromIds: [from.id],
      hitCount: 4,
      hitRunCount: 3,
    });

    expect(await repository().restoreRule(from.id)).toEqual({ id: from.id });

    expect(await readLesson(into.id)).toMatchObject({
      exampleCount: 1,
      falsePositiveCount: 0,
      generalizedFromIds: [],
      hitCount: 2,
      hitRunCount: 2,
      status: 'active',
    });
    expect(await readLesson(from.id)).toMatchObject({
      exampleCount: 3,
      falsePositiveCount: 1,
      hitCount: 2,
      rejectedReason: null,
      status: 'active',
    });
  });

  it('gives the counts back along the whole path when the target was merged again', async () => {
    const [a, b, c] = await Promise.all([
      seedLesson('P-01', { hitCount: 1 }),
      seedLesson('P-02', { hitCount: 2 }),
      seedLesson('P-03', { hitCount: 4 }),
    ]);
    await repository().mergeRules(a.id, b.id);
    await repository().mergeRules(b.id, c.id);
    expect((await readLesson(c.id)).hitCount).toBe(7);

    await repository().restoreRule(a.id);

    expect(await readLesson(a.id)).toMatchObject({ hitCount: 1, status: 'active' });
    expect(await readLesson(b.id)).toMatchObject({ hitCount: 2, status: 'retired' });
    expect(await readLesson(c.id)).toMatchObject({
      generalizedFromIds: [b.id],
      hitCount: 6,
      status: 'active',
    });
  });

  it('follows a target that moved to another group', async () => {
    const into = await seedLesson('P-01', { hitCount: 1 });
    const from = await seedLesson('P-02', { hitCount: 2 });
    await repository().mergeRules(from.id, into.id);
    const moved = await new ExpertiseModel(serverDB, userId).moveRule(into.id, secondDomainId);

    await repository().restoreRule(from.id);

    expect((await readLesson(from.id)).status).toBe('active');
    expect(await readLesson(moved!.id)).toMatchObject({ generalizedFromIds: [], hitCount: 1 });
  });

  it('still restores a merged rule whose target is gone', async () => {
    const into = await seedLesson('P-01');
    const from = await seedLesson('P-02');
    await repository().mergeRules(from.id, into.id);
    await serverDB.delete(expertiseLessons).where(eq(expertiseLessons.id, into.id));

    expect(await repository().restoreRule(from.id)).toEqual({ id: from.id });
    expect((await readLesson(from.id)).status).toBe('active');
  });

  it('leaves alone what is not archived, or not the caller’s', async () => {
    const active = await seedLesson('P-01');
    const rejected = await seedLesson('P-02', { status: 'rejected' });
    const foreign = await seedLesson('P-01', { domainId: foreignDomainId, status: 'retired' });

    for (const { id } of [active, rejected, foreign])
      expect(await repository().restoreRule(id)).toBeNull();
    expect(await readLesson(active.id)).toMatchObject({ currentRevision: 1, status: 'active' });
    expect((await readLesson(rejected.id)).status).toBe('rejected');
    expect((await readLesson(foreign.id)).status).toBe('retired');
  });
});

// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  expertiseDomains,
  expertiseLessonRevisions,
  expertiseLessons,
  expertiseRuns,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { ExpertiseModel } from '../expertise';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'expertise-upkeep-user';
const otherUserId = 'expertise-upkeep-other';
const domainId = 'expertise-upkeep-domain';
const foreignDomainId = 'expertise-upkeep-foreign';

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
const options = { minRuns: 3, unusedSince: daysAgo(90) };

const model = () => new ExpertiseModel(serverDB, userId);

const seedLesson = async (
  code: string,
  overrides: Partial<typeof expertiseLessons.$inferInsert> = {},
) => {
  const [lesson] = await serverDB
    .insert(expertiseLessons)
    .values({
      code,
      createdAt: daysAgo(120),
      domainId,
      polarity: 'rule',
      sections: [{ body: code, key: 'rule' }],
      title: code,
      ...overrides,
    })
    .returning();
  return lesson;
};

let runIndex = 0;
const seedRuns = async (
  count: number,
  startedAt: Date,
  overrides: Partial<typeof expertiseRuns.$inferInsert> = {},
) =>
  serverDB
    .insert(expertiseRuns)
    .values(
      Array.from({ length: count }, () => ({
        actorId: 'agent-1',
        actorType: 'agent' as const,
        domainId,
        runIndex: ++runIndex,
        startedAt,
        subjectId: `topic-${runIndex}`,
        subjectType: 'topic' as const,
        ...overrides,
      })),
    )
    .returning();

const statuses = async (domain = domainId) =>
  Object.fromEntries(
    (
      await serverDB.select().from(expertiseLessons).where(eq(expertiseLessons.domainId, domain))
    ).map(({ code, status }) => [code, status]),
  );

const cleanup = () => serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(expertiseDomains).values(
    [
      { id: domainId, userId },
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

describe('ExpertiseModel.retireUnusedLessons', () => {
  it('archives what practice stopped using and keeps the row', async () => {
    const unused = await seedLesson('P-01', { lastHitAt: daysAgo(100) });
    await seedLesson('P-02', { lastHitAt: daysAgo(80) });
    // Never hit, but too young to judge.
    await seedLesson('P-03', { createdAt: daysAgo(30) });
    // Never hit since it was written 120 days ago.
    await seedLesson('P-04');
    await seedRuns(3, daysAgo(10));

    const retired = await model().retireUnusedLessons(domainId, options);

    expect(retired.map(({ code }) => code).sort()).toEqual(['P-01', 'P-04']);
    expect(await statuses()).toEqual({
      'P-01': 'retired',
      'P-02': 'active',
      'P-03': 'active',
      'P-04': 'retired',
    });
    const row = await model().findLesson(unused.id);
    expect(row).toMatchObject({ rejectedReason: 'unused', title: 'P-01' });
    expect(row!.retiredAt).toBeInstanceOf(Date);
    expect(await model().retireUnusedLessons(domainId, options)).toEqual([]);
  });

  it('forgets nothing in a domain nobody practiced since', async () => {
    await seedLesson('P-01', { lastHitAt: daysAgo(100) });
    // Enough practice, but before the lesson last came up; materials read in are not practice.
    await seedRuns(5, daysAgo(110));
    await seedRuns(2, daysAgo(10));
    const [first] = await seedRuns(1, daysAgo(10), { reflectionKey: 'material:text:1' });
    expect(first.reflectionKey).toBe('material:text:1');

    expect(await model().retireUnusedLessons(domainId, options)).toEqual([]);

    await seedRuns(1, daysAgo(5));
    expect(await model().retireUnusedLessons(domainId, options)).toHaveLength(1);
  });

  it('never archives a lesson the user wrote, edited or enforces', async () => {
    const [run] = await seedRuns(3, daysAgo(10));
    await seedLesson('P-01', { createdByUserId: userId });
    const edited = await seedLesson('P-02', { originRunId: run.id });
    await seedLesson('P-03', { enforcement: 'block', originRunId: run.id });
    // Older ingestion stamped the acting user on lessons it distilled itself.
    await seedLesson('P-04', { createdByUserId: userId, originRunId: run.id });
    // Reworded by the agent, not by a person.
    const consolidated = await seedLesson('P-05', { originRunId: run.id });
    await serverDB.insert(expertiseLessonRevisions).values([
      { changedBy: 'user', lessonId: edited.id, revision: 2, sections: [] },
      { changedBy: 'agent', lessonId: consolidated.id, revision: 2, sections: [] },
    ]);

    const guarded = await model().listProtectedLessonIds(domainId);
    const retired = await model().retireUnusedLessons(domainId, options);

    expect(guarded).toHaveLength(3);
    expect(retired.map(({ code }) => code).sort()).toEqual(['P-04', 'P-05']);
    expect(guarded).not.toEqual(expect.arrayContaining(retired.map(({ id }) => id)));
  });

  it('still knows a lesson the user edited after it moved to another group', async () => {
    const [run] = await seedRuns(3, daysAgo(10));
    const edited = await seedLesson('P-01', { originRunId: run.id });
    const plain = await seedLesson('P-02', { originRunId: run.id });
    await serverDB
      .insert(expertiseLessonRevisions)
      .values({ changedBy: 'user', lessonId: edited.id, revision: 2, sections: [] });
    // Moved twice, as `moveRule` leaves it: the edit stays on the first row.
    const hidden = { originRunId: run.id, status: 'rejected' as const };
    const once = await seedLesson('P-03', { ...hidden, salvagedFromId: edited.id });
    const twice = await seedLesson('P-04', { originRunId: run.id, salvagedFromId: once.id });
    await seedLesson('P-05', { originRunId: run.id, salvagedFromId: plain.id });
    await serverDB
      .update(expertiseLessons)
      .set({ status: 'rejected' })
      .where(inArray(expertiseLessons.id, [edited.id, plain.id]));

    expect(await model().listProtectedLessonIds(domainId)).toEqual([twice.id]);
    const retired = await model().retireUnusedLessons(domainId, options);
    expect(retired.map(({ code }) => code)).toEqual(['P-05']);
  });

  it("does not reach into someone else's domain", async () => {
    await seedLesson('P-01', { createdByUserId: otherUserId, domainId: foreignDomainId });
    await seedLesson('P-02', { domainId: foreignDomainId });
    await seedRuns(3, daysAgo(10), { domainId: foreignDomainId });

    expect(await model().listProtectedLessonIds(foreignDomainId)).toEqual([]);
    expect(await model().retireUnusedLessons(foreignDomainId, options)).toEqual([]);
    expect(await statuses(foreignDomainId)).toEqual({ 'P-01': 'active', 'P-02': 'active' });
  });
});

// @vitest-environment node
import { asc } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, documents, users, works, workVersions } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { DocumentCreatorBackfillRepository } from '../index';

const db: LobeChatDatabase = await getTestDB();
const repo = new DocumentCreatorBackfillRepository(db);
const userId = 'creator-backfill-user';
const writer = 'creator-backfill-writer';
const other = 'creator-backfill-other';
const updatedAt = new Date('2026-06-01T08:00:00Z');

const addDocument = async (
  id: string,
  work?: { agentId?: string; changeType: 'created' | 'updated'; originAgentId?: string },
  createdByAgentId?: string,
) => {
  await db.insert(documents).values({
    createdByAgentId,
    fileType: 'custom/document',
    id,
    source: 'document',
    sourceType: 'api',
    title: id,
    totalCharCount: 1,
    totalLineCount: 1,
    updatedAt,
    userId,
  });
  if (!work) return;

  const tool = { toolIdentifier: 'lobe-notebook', toolName: 'createDocument' };
  await db.insert(works).values({
    ...tool,
    id: `work-${id}`,
    originAgentId: work.originAgentId,
    resourceId: id,
    resourceType: 'document',
    type: 'document',
    userId,
    visibility: 'private',
  });
  await db.insert(workVersions).values([
    {
      ...tool,
      agentId: work.agentId,
      changeType: work.changeType,
      version: 1,
      workId: `work-${id}`,
    },
    { ...tool, agentId: other, changeType: 'updated', version: 2, workId: `work-${id}` },
  ]);
};

/** One full pass in batches of one, as the script runs it. */
const runBackfill = async (apply: boolean) => {
  let cursor = '';
  let planned = 0;
  let written = 0;
  for (;;) {
    const batch = await repo.nextBatch(cursor, 1);
    if (batch.length === 0) return { planned, written };
    const creators = await repo.plan(batch);
    planned += creators.length;
    if (apply) written += await repo.apply(creators);
    cursor = batch.at(-1)!.workId;
  }
};

const creatorsById = async () =>
  Object.fromEntries(
    (
      await db
        .select({ agentId: documents.createdByAgentId, id: documents.id })
        .from(documents)
        .orderBy(asc(documents.id))
    ).map(({ agentId, id }) => [id, agentId]),
  );

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values([
    { id: writer, userId },
    { id: other, userId },
  ]);
  await addDocument('by-user');
  await addDocument('edited-by-agent', { agentId: writer, changeType: 'updated' });
  await addDocument('made-by-agent', { agentId: writer, changeType: 'created' });
  await addDocument('origin-only', { changeType: 'created', originAgentId: writer });
  await addDocument('agent-gone', { changeType: 'created' });
  await addDocument('recorded', { agentId: writer, changeType: 'created' }, other);
});

describe('DocumentCreatorBackfillRepository', () => {
  it('credits only documents whose Work says an agent made them', async () => {
    expect(await runBackfill(true)).toEqual({ planned: 2, written: 2 });
    expect(await creatorsById()).toEqual({
      'agent-gone': null,
      'by-user': null,
      'edited-by-agent': null,
      'made-by-agent': writer,
      'origin-only': writer,
      'recorded': other,
    });
  });

  it('leaves the update time alone', async () => {
    await runBackfill(true);

    const rows = await db.select({ updatedAt: documents.updatedAt }).from(documents);
    expect(rows.every((row) => row.updatedAt.getTime() === updatedAt.getTime())).toBe(true);
  });

  it('writes nothing on a dry run, nor on a second pass', async () => {
    expect(await runBackfill(false)).toEqual({ planned: 2, written: 0 });
    expect((await creatorsById())['made-by-agent']).toBeNull();

    await runBackfill(true);
    expect(await runBackfill(true)).toEqual({ planned: 0, written: 0 });
  });
});

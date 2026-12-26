// @vitest-environment node
import { FileSource, FilesTabs } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents } from '../../../schemas/agent';
import { documents, files, knowledgeBaseFiles, knowledgeBases } from '../../../schemas/file';
import { users } from '../../../schemas/user';
import { works, workVersions } from '../../../schemas/work';
import { workspaces } from '../../../schemas/workspace';
import type { LobeChatDatabase } from '../../../type';
import { KnowledgeRepo } from '../index';

const me = 'creators-me';
const mate = 'creators-mate';
const workspaceId = 'creators-ws';
const scanner = 'creators-agent-scanner';
const writer = 'creators-agent-writer';
const mateAgent = 'creators-agent-mate-private';

const db: LobeChatDatabase = await getTestDB();

const addPage = (id: string, extra: Partial<typeof documents.$inferInsert> = {}) =>
  db.insert(documents).values({
    fileType: 'custom/document',
    filename: id,
    id,
    source: 'document',
    sourceType: 'api',
    title: id,
    totalCharCount: 1,
    totalLineCount: 1,
    userId: me,
    ...extra,
  });

const addFile = (id: string, extra: Partial<typeof files.$inferInsert> = {}) =>
  db.insert(files).values({
    fileType: 'application/pdf',
    id,
    name: `${id}.pdf`,
    size: 1,
    url: id,
    userId: me,
    ...extra,
  });

/** A file an agent's run stored and registered as a Work. */
const deliver = async (
  id: string,
  { agentId, editedBy, ...extra }: Partial<typeof works.$inferInsert> & Record<string, any>,
) => {
  await addFile(id, {
    refType: 'message',
    source: FileSource.ToolResult,
    ...(extra.workspaceId && { workspaceId: extra.workspaceId }),
  });
  await db.insert(works).values({
    id: `work-${id}`,
    originAgentId: agentId,
    resourceId: id,
    resourceType: 'file',
    toolIdentifier: 'cli',
    toolName: 'work',
    type: 'file',
    userId: me,
    visibility: 'public',
    ...extra,
  });
  const [version] = await db
    .insert(workVersions)
    .values({
      agentId: editedBy,
      changeType: 'created',
      metadata: { fileId: id } as any,
      toolIdentifier: 'cli',
      toolName: 'work',
      version: 1,
      workId: `work-${id}`,
    } as typeof workVersions.$inferInsert)
    .returning();
  await db
    .update(works)
    .set({ currentVersionId: version.id })
    .where(eq(works.id, `work-${id}`));
};

const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
const agentOf = (rows: { creatorAgent?: any; id: string }[]) =>
  Object.fromEntries(rows.map((row) => [row.id, row.creatorAgent?.id ?? null]));

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([
    { fullName: 'Me', id: me },
    { fullName: 'Mate', id: mate },
  ]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'ws', primaryOwnerId: me, slug: workspaceId });
});

describe('personal scope', () => {
  beforeEach(async () => {
    await db.insert(agents).values([
      { avatar: '🛰', id: scanner, title: 'Scanner', userId: me },
      { id: writer, slug: 'inbox', userId: me, virtual: true },
    ]);
    await addPage('page-mine');
    await addPage('page-scanner', { createdByAgentId: scanner });
    await addPage('page-deleted-agent', { createdByAgentId: 'creators-agent-gone' });
    await addFile('file-mine');
    await deliver('file-writer', { agentId: writer });
  });

  const repo = () => new KnowledgeRepo(db, me);

  it('names the agent behind pages and delivered files, and none for my own', async () => {
    const rows = await repo().queryHomeItems();
    const byId = new Map(rows.map((row) => [row.id, row.creatorAgent]));

    expect(byId.get('page-mine')).toBeNull();
    expect(byId.get('file-mine')).toBeNull();
    expect(byId.get('page-scanner')).toMatchObject({ avatar: '🛰', id: scanner, name: 'Scanner' });
    // The built-in agent stores no title of its own.
    expect(byId.get('file-writer')?.name).toBeTruthy();
    expect(byId.get('page-deleted-agent')).toEqual({ id: 'creators-agent-gone', name: null });
  });

  it('leaves what agents made out of the self list', async () => {
    expect(ids(await repo().queryHomeItems({ creator: 'self' }))).toEqual([
      'file-mine',
      'page-mine',
    ]);
  });

  it('narrows to one agent or to what no agent made', async () => {
    const by = async (creatorAgentId: string | null) =>
      ids(await repo().queryHomeItems({ creatorAgentId }));

    expect(await by(scanner)).toEqual(['page-scanner']);
    expect(await by(writer)).toEqual(['file-writer']);
    expect(await by(null)).toEqual(['file-mine', 'page-mine']);
  });

  it('keeps a file whose Work names no agent as mine', async () => {
    await deliver('file-no-agent', {});

    expect(ids(await repo().queryHomeItems({ creatorAgentId: null }))).toContain('file-no-agent');
  });

  it('credits a file to the agent that first delivered it, not to a later editor', async () => {
    await deliver('file-edited', { agentId: scanner, editedBy: writer });

    expect(ids(await repo().queryHomeItems({ creatorAgentId: scanner }))).toContain('file-edited');
    expect(agentOf(await repo().queryHomeItems())['file-edited']).toBe(scanner);
  });

  it('offers the agents that made something, without deleted ones', async () => {
    const { agents, users } = await repo().listCreators();

    expect(ids(agents)).toEqual([scanner, writer].sort());
    expect(users).toEqual([]);
  });

  it('narrows a library, whose pages list through their file row', async () => {
    await db.insert(knowledgeBases).values({ id: 'creators-kb', name: 'KB', userId: me });
    for (const [id, createdByAgentId] of [
      ['kb-mine', undefined],
      ['kb-scanner', scanner],
    ] as const) {
      await addFile(`${id}-file`, { fileType: 'custom/document', refType: 'library' });
      await db
        .insert(knowledgeBaseFiles)
        .values({ fileId: `${id}-file`, knowledgeBaseId: 'creators-kb', userId: me });
      await addPage(id, { createdByAgentId, fileId: `${id}-file`, knowledgeBaseId: 'creators-kb' });
    }

    const list = (creatorAgentId?: string | null) =>
      repo().query({
        category: FilesTabs.All,
        creatorAgentId,
        includeCreator: true,
        knowledgeBaseId: 'creators-kb',
      });

    expect(agentOf(await list())).toEqual({ 'kb-mine': null, 'kb-scanner': scanner });
    expect(ids(await list(scanner))).toEqual(['kb-scanner']);
    expect(ids(await list(null))).toEqual(['kb-mine']);
    expect(ids((await repo().listCreators({ knowledgeBaseId: 'creators-kb' })).agents)).toEqual([
      scanner,
    ]);
    // The drive lists these pages through their file row, so it offers their agent too.
    expect(ids((await repo().listCreators({ filesOnly: true })).agents)).toEqual(
      [scanner, writer].sort(),
    );
  });
});

describe('workspace scope', () => {
  beforeEach(async () => {
    await db.insert(agents).values([
      { id: scanner, title: 'Scanner', userId: me, visibility: 'public', workspaceId },
      { id: mateAgent, title: 'Secret', userId: mate, visibility: 'private', workspaceId },
    ]);
    await addPage('ws-mine', { workspaceId });
    await addPage('ws-mine-scanner', { createdByAgentId: scanner, workspaceId });
    await addPage('ws-mate', { userId: mate, workspaceId });
    await addPage('ws-mate-scanner', { createdByAgentId: scanner, userId: mate, workspaceId });
    await addPage('ws-mate-private', { createdByAgentId: mateAgent, userId: mate, workspaceId });
  });

  const repo = () => new KnowledgeRepo(db, me, workspaceId);

  it('narrows by member and by agent independently', async () => {
    expect(
      ids(await repo().queryHomeItems({ creatorAgentId: scanner, creatorUserId: mate })),
    ).toEqual(['ws-mate-scanner']);
    expect(ids(await repo().queryHomeItems({ creatorAgentId: scanner }))).toEqual([
      'ws-mate-scanner',
      'ws-mine-scanner',
    ]);
    expect(ids(await repo().queryHomeItems({ creatorUserId: mate }))).toEqual([
      'ws-mate',
      'ws-mate-private',
      'ws-mate-scanner',
    ]);
  });

  it("does not reveal another member's private agent", async () => {
    const row = (await repo().queryHomeItems()).find(({ id }) => id === 'ws-mate-private');
    expect(row?.creatorAgent).toEqual({ id: mateAgent, name: null });

    const { agents, users } = await repo().listCreators();
    expect(ids(agents)).toEqual([scanner]);
    expect(ids(users)).toEqual([mate, me].sort());
  });

  it('offers nobody who only made something in a knowledge base the caller cannot browse', async () => {
    const hidden = 'creators-kb-restricted';
    const hiddenAgent = 'creators-agent-hidden';
    await db.insert(users).values({ fullName: 'Hidden', id: 'creators-hidden' });
    await db.insert(agents).values({
      id: hiddenAgent,
      title: 'Hidden',
      userId: mate,
      visibility: 'public',
      workspaceId,
    });
    await db
      .insert(knowledgeBases)
      .values({ id: hidden, name: 'KB', userId: mate, visibility: 'public', workspaceId });
    await addFile('ws-hidden-file', {
      fileType: 'custom/document',
      refType: 'library',
      userId: 'creators-hidden',
      workspaceId,
    });
    await db.insert(knowledgeBaseFiles).values({
      fileId: 'ws-hidden-file',
      knowledgeBaseId: hidden,
      userId: 'creators-hidden',
      workspaceId,
    });
    await addPage('ws-hidden', {
      createdByAgentId: hiddenAgent,
      fileId: 'ws-hidden-file',
      knowledgeBaseId: hidden,
      userId: 'creators-hidden',
      workspaceId,
    });

    for (const filesOnly of [false, true]) {
      const open = await repo().listCreators({ filesOnly });
      expect(ids(open.agents)).toContain(hiddenAgent);
      expect(ids(open.users)).toContain('creators-hidden');

      const narrowed = await repo().listCreators({ excludeKnowledgeBaseIds: [hidden], filesOnly });
      expect(ids(narrowed.agents)).not.toContain(hiddenAgent);
      expect(ids(narrowed.users)).not.toContain('creators-hidden');
    }
  });
});

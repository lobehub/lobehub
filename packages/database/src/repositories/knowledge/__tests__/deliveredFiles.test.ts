// @vitest-environment node
import { FileSource, FilesTabs, ResourceSourceFilter } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { files } from '../../../schemas/file';
import { users } from '../../../schemas/user';
import { works, workVersions } from '../../../schemas/work';
import { workspaces } from '../../../schemas/workspace';
import type { LobeChatDatabase } from '../../../type';
import { KnowledgeRepo } from '../index';

const me = 'delivered-me';
const mate = 'delivered-mate';
const workspaceId = 'delivered-ws';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const db: LobeChatDatabase = await getTestDB();

const addFile = (id: string, extra: Partial<typeof files.$inferInsert> = {}) =>
  db.insert(files).values({
    fileType: PPTX,
    id,
    name: `${id}.pptx`,
    // What an upload with this source records: the message that produced it.
    refType: 'message',
    size: 1,
    source: FileSource.ToolResult,
    url: id,
    userId: me,
    ...extra,
  });

/** A file Work whose versions are `fileIds`, the last one current. */
const addWork = async (
  id: string,
  fileIds: string[],
  extra: Partial<typeof works.$inferInsert> = {},
) => {
  await db.insert(works).values({
    id,
    resourceId: id,
    resourceType: 'file',
    toolIdentifier: 'cli',
    toolName: 'work',
    type: 'file',
    userId: me,
    visibility: 'private',
    ...extra,
  });
  for (const [index, fileId] of fileIds.entries()) {
    const [version] = await db
      .insert(workVersions)
      .values({
        changeType: index === 0 ? 'created' : 'updated',
        metadata: { fileId } as any,
        toolIdentifier: 'cli',
        toolName: 'work',
        version: index + 1,
        workId: id,
      } as typeof workVersions.$inferInsert)
      .returning();
    await db.update(works).set({ currentVersionId: version.id }).where(eq(works.id, id));
  }
};

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: me }, { id: mate }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'ws', primaryOwnerId: me, slug: workspaceId });
});

const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
const drive = {
  category: FilesTabs.All,
  filesOnly: true,
  includeContent: false,
  parentId: null,
  showFilesInKnowledgeBase: true,
};

describe('files an agent delivered as a Work', () => {
  it('lists the current version, and neither the old one nor a plain tool image', async () => {
    await addFile('deck-v1');
    await addFile('deck-v2');
    await addFile('read-image');
    await addWork('work-deck', ['deck-v1', 'deck-v2']);
    const repo = new KnowledgeRepo(db, me);

    expect(ids(await repo.queryHomeItems())).toEqual(['deck-v2']);
    expect(ids(await repo.query(drive))).toEqual(['deck-v2']);
    expect(ids(await repo.queryRecent(12, 'file'))).toEqual(['deck-v2']);
  });

  it('lists one stored before files recorded a ref', async () => {
    await addFile('old-deck', { refType: null });
    await addWork('work-old', ['old-deck']);

    expect(ids(await new KnowledgeRepo(db, me).query(drive))).toEqual(['old-deck']);
  });

  it('counts as generated, not uploaded', async () => {
    await addFile('deck');
    await addWork('work-deck', ['deck']);
    const repo = new KnowledgeRepo(db, me);

    const by = (sourceFilter: ResourceSourceFilter) => repo.query({ ...drive, sourceFilter });
    expect(ids(await by(ResourceSourceFilter.Generated))).toEqual(['deck']);
    expect(ids(await by(ResourceSourceFilter.Uploaded))).toEqual([]);
  });

  it('keeps sources other surfaces own hidden', async () => {
    await addFile('evidence', { source: FileSource.Acceptance });
    await addWork('work-evidence', ['evidence']);

    expect(await new KnowledgeRepo(db, me).query(drive)).toEqual([]);
  });

  it("follows the file and the Work's own visibility in a workspace", async () => {
    await addFile('shared', { visibility: 'public', workspaceId });
    await addFile('secret', { visibility: 'private', workspaceId });
    await addWork('work-shared', ['shared'], { visibility: 'public', workspaceId });
    await addWork('work-secret', ['secret'], { visibility: 'private', workspaceId });

    expect(ids(await new KnowledgeRepo(db, mate, workspaceId).query(drive))).toEqual(['shared']);
    expect(await new KnowledgeRepo(db, mate).query(drive)).toEqual([]);
  });

  it("never lists what an Agent Share visitor's run produced", async () => {
    await addFile('visitor', { metadata: { agentShare: { shareId: 's' } } as any });
    await addWork('work-visitor', ['visitor']);

    expect(await new KnowledgeRepo(db, me).query(drive)).toEqual([]);
  });
});

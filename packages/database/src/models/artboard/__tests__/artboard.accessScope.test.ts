// @vitest-environment node
import { agentShareFileAccessScope, FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { files, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ArtboardFileModel } from '../../artboardFile';
import { ArtboardCommentModel } from '../comment';
import { ArtboardModel, ArtboardRevisionConflictError } from '../index';
import { ArtboardStructureModel } from '../structure';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'artboard-scope-owner';
const visitorA = agentShareFileAccessScope({ shareId: 'share_1', visitorUserId: 'visitor_a' });
const visitorB = agentShareFileAccessScope({ shareId: 'share_1', visitorUserId: 'visitor_b' });
const otherShare = agentShareFileAccessScope({ shareId: 'share_2', visitorUserId: 'visitor_a' });

const owner = new ArtboardModel(serverDB, userId);
const forA = new ArtboardModel(serverDB, userId, undefined, visitorA);
const others = [
  owner,
  new ArtboardModel(serverDB, userId, undefined, visitorB),
  new ArtboardModel(serverDB, userId, undefined, otherShare),
];

const cleanup = () => serverDB.delete(users).where(eq(users.id, userId));

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await cleanup();
});

describe('artboards of a shared Agent visitor', () => {
  it('stamps the board with the visitor and reads it back in their scope', async () => {
    const board = await forA.create({ title: '访客的画板' });

    expect(board.metadata).toEqual({
      agentShare: { shareId: 'share_1', visitorUserId: 'visitor_a' },
    });
    expect((await forA.findById(board.id))?.id).toBe(board.id);
    expect((await forA.listRecent()).map((row) => row.id)).toEqual([board.id]);
  });

  it('keeps the board from the owner, another visitor and another share', async () => {
    const board = await forA.create({ title: '访客的画板' });

    for (const model of others) {
      expect(await model.findById(board.id)).toBeUndefined();
      expect(await model.listRecent()).toEqual([]);
      expect(await model.listSummaries()).toEqual([]);
      await expect(model.update(board.id, { expectedRevision: 1 })).rejects.toBeInstanceOf(
        ArtboardRevisionConflictError,
      );
      await model.delete(board.id);
    }
    expect((await forA.findById(board.id))?.revision).toBe(1);
  });

  it("keeps the owner's boards from a visitor who has the id", async () => {
    const board = await owner.create({ title: '主人的画板' });

    expect(board.metadata).toBeNull();
    expect(await forA.findById(board.id)).toBeUndefined();
    expect(await forA.listRecent()).toEqual([]);
    expect(
      await new ArtboardStructureModel(serverDB, userId, undefined, visitorA).getStructure(
        board.id,
      ),
    ).toBeFalsy();
    expect(
      await new ArtboardCommentModel(serverDB, userId, undefined, visitorA).listThreads(board.id),
    ).toEqual([]);
    expect((await owner.findById(board.id))?.id).toBe(board.id);
  });

  it('carries the scope into a transaction', async () => {
    const own = await owner.create({ title: '主人的画板' });
    const board = await forA.create({ title: '访客的画板' });

    await serverDB.transaction(async (tx) => {
      expect(await forA.withTransaction(tx).findById(own.id)).toBeUndefined();
      const structure = new ArtboardStructureModel(
        serverDB,
        userId,
        undefined,
        visitorA,
      ).withTransaction(tx);
      expect((await structure.getStructure(board.id))?.pages).toHaveLength(1);
      expect(await structure.getStructure(own.id)).toBeFalsy();
    });
  });

  it("stamps the board's file rows, so they are not the owner's files", async () => {
    const board = await forA.create({ title: '访客的画板' });
    const stored = { contentType: 'text/html', key: 'k/a.html', path: 'a.html', size: 10 };

    await new ArtboardFileModel(serverDB, userId, undefined, visitorA).record(
      board.id,
      [stored],
      [],
    );
    await new ArtboardFileModel(serverDB, userId).record('art_own', [stored], []);

    const rows = await serverDB.select().from(files).where(eq(files.source, FileSource.Artboard));
    const metadataOf = (id: string) =>
      rows.find((row) => (row.metadata as { artboardId: string }).artboardId === id)?.metadata;
    expect(metadataOf(board.id)).toMatchObject({
      agentShare: { shareId: 'share_1', visitorUserId: 'visitor_a' },
    });
    expect(metadataOf('art_own')).not.toHaveProperty('agentShare');
  });
});

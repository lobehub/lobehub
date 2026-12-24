// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { artboardBoards, tasks, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ArtboardModel } from '../index';
import { ArtboardStructureError, ArtboardStructureModel } from '../structure';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'artboard-structure-empty-page-user';
const taskId = 'task_abs_empty_page';

const artboards = new ArtboardModel(serverDB, userId);
const structure = new ArtboardStructureModel(serverDB, userId);

const cleanup = async () => {
  await serverDB.delete(tasks).where(eq(tasks.id, taskId));
  await serverDB.delete(users).where(inArray(users.id, [userId]));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(tasks).values({
    createdByUserId: userId,
    id: taskId,
    identifier: 'EP-1',
    instruction: 'design onboarding',
    seq: 1,
  });
});

afterEach(cleanup);

const seed = async () => {
  const artboard = await artboards.create({ taskId, title: '空白页' });
  const [page] = (await structure.getStructure(artboard.id))!.pages;
  const group = await structure.createGroup(artboard.id, {
    kind: 'options',
    pageId: page.id,
    rect: { h: 600, w: 1500, x: 0, y: 0 },
    title: '选项',
  });
  return { artboard, group, page };
};

const boardsOf = (artboardId: string) =>
  serverDB.select().from(artboardBoards).where(eq(artboardBoards.artboardId, artboardId));

describe('ArtboardStructureModel · board without a page', () => {
  it('refuses a board created with an empty page id at the page reference', async () => {
    const { artboard, group } = await seed();

    // No page to compare the group with, so the placement check stops early;
    // the page reference then refuses the row.
    const error = await structure
      .createBoard(artboard.id, {
        groupId: group.id,
        pageId: '',
        rect: { h: 400, w: 640, x: 0, y: 0 },
        title: '无页',
        type: 'html',
      })
      .catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(ArtboardStructureError);
    // 23503: foreign_key_violation on artboard_boards.page_id
    expect(error).toMatchObject({ cause: { code: '23503' } });
    expect(await boardsOf(artboard.id)).toEqual([]);
  });

  it('refuses moving a board onto an empty page id and keeps it where it was', async () => {
    const { artboard, group, page } = await seed();
    const board = await structure.createBoard(artboard.id, {
      groupId: group.id,
      pageId: page.id,
      rect: { h: 400, w: 640, x: 0, y: 0 },
      title: '首页',
      type: 'html',
    });

    await expect(structure.updateBoard(board.id, { pageId: '' })).rejects.toMatchObject({
      cause: { code: '23503' },
    });

    const [stored] = await boardsOf(artboard.id);
    expect(stored).toMatchObject({ groupId: group.id, id: board.id, pageId: page.id });
  });
});

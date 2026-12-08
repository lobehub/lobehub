// @vitest-environment node
import { createHash } from 'node:crypto';

import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import type { ArtboardOp } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TaskModel } from '@/database/models/task';
import {
  acceptanceFlowEdges,
  acceptanceFlowNodes,
  acceptanceFlows,
  acceptances,
  agents,
  artboardBoards,
  artboardComments,
  artboardGroups,
  files,
  projects,
  tasks,
  topics,
  users,
} from '@/database/schemas';

import { ArtboardServiceError } from '../errors';
import type { ArtboardBlobStore } from '../files';
import { ArtboardService } from '../index';
import type { ArtboardSourceResolver } from '../sources';

const userId = 'artboard-service-user';
const projectId = 'prj_artboard_service';
const projectTopicId = 'tpc_artboard_project';
const looseTopicId = 'tpc_artboard_loose';
const context = { topicId: projectTopicId };

const db: LobeChatDatabase = await getTestDB();

const shotBytes = new Uint8Array([137, 80, 78, 71]);

const sources: ArtboardSourceResolver = {
  imageBytes: async (fileRef) =>
    fileRef === 'msg_1.image_1' ? { bytes: shotBytes, contentType: 'image/png' } : undefined,
  importPage: async () => undefined,
};

const blobs = new Map<string, Uint8Array>();
const fileStore: ArtboardBlobStore = {
  delete: async (keys) => {
    for (const key of keys) blobs.delete(key);
  },
  list: async (prefix) =>
    [...blobs]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, bytes]) => ({ etag: sha(bytes), key, size: bytes.byteLength })),
  presignWrite: async (key) => ({ url: `memory://${key}` }),
  read: async (key) => {
    const bytes = blobs.get(key);
    if (!bytes) throw new Error(`NoSuchKey ${key}`);
    return bytes;
  },
  write: async (key, bytes) => {
    blobs.set(key, bytes);
  },
};

// The object store's ETag: MD5 of the bytes for a single-part upload.
function sha(content: string | Uint8Array) {
  return createHash('md5').update(content).digest('hex');
}

const emptyHtml = '<!doctype html><body style="background:#111;color:#eee">空项目</body>';
const ingestHtml = '<!doctype html><svg width="40" height="40"><circle r="20" fill="#f50"/></svg>';

const baseFiles = {
  writes: [
    { content: emptyHtml, path: 'pages/empty.html' },
    { content: ingestHtml, path: 'pages/ingest.html' },
  ],
};

const service = () =>
  new ArtboardService(db, userId, undefined, { context: { agentId: null }, fileStore, sources });

const fileBoard = (ref: string, path: string, x: number, groupId = 'j'): ArtboardOp => ({
  board: { groupId, source: { kind: 'file', path }, title: ref, x, y: 0 },
  ref,
  type: 'addBoard',
});

const journeyOps = (): ArtboardOp[] => [
  { group: { kind: 'journey', title: '首次进入' }, ref: 'j', type: 'addGroup' },
  fileBoard('empty', 'pages/empty.html', 0),
  fileBoard('ingest', 'pages/ingest.html', 720),
  { edge: { from: 'empty', label: '点接入', to: 'ingest' }, type: 'addEdge' },
];

const optionOps = (): ArtboardOp[] => [
  { ref: 'r', round: { title: '布局' }, type: 'addRound' },
  { group: { kind: 'options', title: '方案' }, ref: 'o', type: 'addGroup' },
  {
    board: {
      groupId: 'o',
      recommended: true,
      roundId: 'r',
      source: { kind: 'file', path: 'pages/empty.html' },
      title: 'A',
      x: 0,
      y: 600,
    },
    type: 'addBoard',
  },
  {
    board: {
      groupId: 'o',
      roundId: 'r',
      source: { kind: 'file', path: 'pages/ingest.html' },
      title: 'B',
      x: 720,
      y: 600,
    },
    type: 'addBoard',
  },
];

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ArtboardServiceError) return error;
    throw error;
  }
  throw new Error('expected an ArtboardServiceError');
};

const createJourney = (extra: ArtboardOp[] = []) =>
  service().create({ files: baseFiles, ops: [...journeyOps(), ...extra], title: '画板' }, context);

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(projects).values({ id: projectId, name: 'Onboarding', userId });
  await db.insert(topics).values([
    { id: projectTopicId, projectId, title: '需求讨论', userId },
    { id: looseTopicId, title: '随便聊聊', userId },
  ]);
  await db.insert(files).values({
    fileType: 'image/png',
    id: 'file_shot',
    name: 'shot.png',
    size: 1,
    url: 's',
    userId,
  });
  blobs.clear();
});

afterEach(async () => {
  await db.delete(tasks).where(eq(tasks.createdByUserId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe('ArtboardService.create', () => {
  it('uses the task passed in, and stores each board as a row pointing at its file', async () => {
    const task = await new TaskModel(db, userId).create({ instruction: '首次进入', projectId });
    const result = await service().create(
      { files: baseFiles, ops: journeyOps(), taskId: task.identifier, title: '新用户首次进入项目' },
      { topicId: looseTopicId },
    );

    expect(result.artboard).toMatchObject({
      phase: 'discuss',
      projectId,
      revision: 1,
      taskId: task.id,
      topicId: looseTopicId,
    });
    expect(result.task).toEqual({ id: task.id, identifier: task.identifier });
    const { boards, edges, groups, pages } = result.artboard.content;
    expect(pages).toHaveLength(1);
    expect(boards.map((b) => b.source)).toEqual([
      { hash: sha(emptyHtml), kind: 'file', path: 'pages/empty.html' },
      { hash: sha(ingestHtml), kind: 'file', path: 'pages/ingest.html' },
    ]);
    expect(boards.map((b) => b.type)).toEqual(['html', 'html']);
    expect(edges).toMatchObject([{ from: boards[0].id, label: '点接入', to: boards[1].id }]);
    expect(result.changedIds).toEqual([groups[0].id, boards[0].id, boards[1].id, edges[0].id]);

    const rows = await db
      .select()
      .from(artboardBoards)
      .where(eq(artboardBoards.projectId, projectId));
    expect(rows).toHaveLength(2);
  });

  it('wraps a group around its boards and keeps board positions in page coordinates', async () => {
    const { artboard } = await createJourney();
    const [group] = artboard.content.groups;

    expect(group.rect).toEqual({ h: 400 + 144 + 48, w: 720 + 640 + 96, x: -48, y: -144 });
    expect(artboard.content.boards.map((b) => b.rect)).toEqual([
      { h: 400, w: 640, x: 0, y: 0 },
      { h: 400, w: 640, x: 720, y: 0 },
    ]);
    const stored = await db
      .select({ rect: artboardBoards.rect })
      .from(artboardBoards)
      .where(eq(artboardBoards.groupId, group.id));
    expect(stored.map((row) => row.rect.x).sort((a, b) => a - b)).toEqual([48, 768]);
  });

  it('refuses a group whose frame lands on another group, and names both', async () => {
    const overlapping = optionOps().map((op) =>
      op.type === 'addBoard' ? { ...op, board: { ...op.board, y: 300 } } : op,
    );

    const error = await errorOf(createJourney(overlapping));

    expect(error.code).toBe('invalid');
    expect(error.message).toContain('首次进入');
    expect(error.message).toContain('方案');
    expect((await createJourney(optionOps())).artboard.content.groups).toHaveLength(2);
  });

  it('takes an edge without a label', async () => {
    const { artboard } = await service().create(
      {
        files: baseFiles,
        ops: [
          { group: { kind: 'journey', title: '首次进入' }, ref: 'j', type: 'addGroup' },
          fileBoard('empty', 'pages/empty.html', 0),
          fileBoard('ingest', 'pages/ingest.html', 720),
          { edge: { from: 'empty', to: 'ingest' }, type: 'addEdge' },
        ],
        title: '画板',
      },
      context,
    );

    expect(artboard.content.edges.map((edge) => edge.label)).toEqual(['']);
  });

  it('names the default page after the first page it is created with, leaving no empty page', async () => {
    const { artboard } = await service().create(
      {
        files: baseFiles,
        ops: [
          { page: { name: '聊天里的卡片' }, ref: 'chat', type: 'addPage' },
          { page: { name: '升级流程' }, ref: 'flow', type: 'addPage' },
          { group: { kind: 'other', pageId: 'chat', title: '卡片' }, type: 'addGroup' },
          { group: { kind: 'other', pageId: 'flow', title: '流程' }, type: 'addGroup' },
        ],
        title: '移动端升级提示',
      },
      context,
    );

    const { groups, pages } = artboard.content;
    expect(pages.map((p) => p.name)).toEqual(['聊天里的卡片', '升级流程']);
    expect(groups.map((g) => g.pageId)).toEqual([pages[0].id, pages[1].id]);
  });

  it('keeps the default page when content lands on it before a page is added', async () => {
    const { artboard } = await service().create(
      {
        files: baseFiles,
        ops: [
          { group: { kind: 'other', title: '默认页上的组' }, type: 'addGroup' },
          { page: { name: '第二页' }, type: 'addPage' },
        ],
        title: '画板',
      },
      context,
    );

    const { groups, pages } = artboard.content;
    expect(pages.map((p) => p.name)).toEqual(['Page 1', '第二页']);
    expect(groups.map((g) => g.pageId)).toEqual([pages[0].id]);
  });

  it('adds a page next to the existing ones on update', async () => {
    const { artboard } = await service().create({ files: baseFiles, title: '画板' }, context);

    const result = await service().update(artboard.id, artboard.revision, [
      { page: { name: '新页' }, type: 'addPage' },
    ]);

    expect(result.artboard.content.pages.map((p) => p.name)).toEqual(['Page 1', '新页']);
  });

  it('links the conversation’s project but creates no task when none is given', async () => {
    const result = await service().create(
      { files: baseFiles, description: '讨论首次进入的流程', title: '首次进入' },
      context,
    );

    expect(result.task).toBeNull();
    expect(result.artboard).toMatchObject({ projectId, taskId: null });
    expect(await db.select().from(tasks).where(eq(tasks.createdByUserId, userId))).toEqual([]);
  });

  it('creates neither a board nor a task when an op is refused', async () => {
    const error = await errorOf(
      service().create(
        {
          files: baseFiles,
          ops: [
            { group: { kind: 'journey', title: 'A' }, type: 'addGroup' },
            { group: { kind: 'journey', title: 'B' }, type: 'addGroup' },
          ],
          title: '画板',
        },
        context,
      ),
    );

    expect(error).toMatchObject({ code: 'invalid', data: { opIndex: 1 } });
    expect(await db.select().from(tasks).where(eq(tasks.createdByUserId, userId))).toEqual([]);
    expect(await db.select().from(artboardGroups).where(eq(artboardGroups.userId, userId))).toEqual(
      [],
    );
  });

  it('creates a board outside any project, owned by its conversation', async () => {
    const { artboard, task } = await service().create(
      { files: baseFiles, title: '画板' },
      { topicId: looseTopicId },
    );

    expect(task).toBeNull();
    expect(artboard).toMatchObject({ projectId: null, taskId: null, topicId: looseTopicId });
    expect((await service().list({ topicId: looseTopicId })).map((a) => a.id)).toEqual([
      artboard.id,
    ]);
    expect((await service().listRecent()).map((a) => a.id)).toContain(artboard.id);
  });

  it('refuses a second board for one task and names the first', async () => {
    const task = await new TaskModel(db, userId).create({ instruction: 'x', projectId });
    const first = await service().create({ files: baseFiles, taskId: task.id, title: 'A' }, {});

    const error = await errorOf(
      service().create({ files: baseFiles, taskId: task.id, title: 'B' }, {}),
    );
    expect(error.code).toBe('exists');
    expect(error.data.artboardId).toBe(first.artboard.id);
  });

  it('lays a board out before its file exists, then fills it in once the file is written', async () => {
    const { artboard } = await service().create(
      {
        ops: [
          { group: { kind: 'references', title: '参考' }, ref: 'o', type: 'addGroup' },
          fileBoard('x', 'pages/later.html', 0, 'o'),
        ],
        title: '画板',
      },
      context,
    );
    expect(artboard.content.boards[0].source).toEqual({
      hash: null,
      kind: 'file',
      path: 'pages/later.html',
    });

    await service().writeFiles(artboard.id, {
      writes: [{ content: '<p>later</p>', path: 'pages/later.html' }],
    });

    const { artboard: filled } = await service().read(artboard.id);
    expect(filled.content.boards[0].source?.hash).toBe(sha('<p>later</p>'));
  });

  it('copies an image ref into the artboard and shows it as an image board', async () => {
    const created = await service().create(
      {
        files: { writes: [{ fileRef: 'msg_1.image_1', path: 'shots/home.png' }] },
        ops: [
          { group: { kind: 'references', title: '参考' }, ref: 'r', type: 'addGroup' },
          {
            board: {
              groupId: 'r',
              source: { kind: 'file', path: 'shots/home.png' },
              title: '截图',
              x: 0,
              y: 0,
            },
            type: 'addBoard',
          },
        ],
        title: '画板',
      },
      context,
    );
    expect(created.artboard.content.boards[0]).toMatchObject({
      source: { kind: 'file', path: 'shots/home.png' },
      type: 'image',
    });
  });

  it('hands the viewer a signed base URL for the artboard files', async () => {
    vi.stubEnv('KEY_VAULTS_SECRET', 'test-secret');
    const { artboard } = await createJourney();

    const { fileBaseUrl } = await service().get(artboard.id);

    expect(fileBaseUrl).toMatch(/^\/artboard-files\/[\w-]+\.[\w-]+\/$/);
    vi.unstubAllEnvs();
  });

  it('refuses a board type that does not match its file', async () => {
    const error = await errorOf(
      service().create(
        {
          files: baseFiles,
          ops: [
            { group: { kind: 'references', title: '参考' }, ref: 'o', type: 'addGroup' },
            {
              board: {
                groupId: 'o',
                source: { kind: 'file', path: 'pages/empty.html' },
                title: 'x',
                type: 'image',
                x: 0,
                y: 0,
              },
              type: 'addBoard',
            },
          ],
          title: '画板',
        },
        context,
      ),
    );
    expect(error.code).toBe('invalid');
  });
});

describe('ArtboardService.update and read', () => {
  it('rejects a stale revision', async () => {
    const { artboard } = await createJourney();
    const [first, second] = artboard.content.boards;

    const updated = await service().update(artboard.id, 1, [
      { id: first.id, patch: { title: '新的空项目' }, type: 'updateBoard' },
    ]);
    expect(updated).toMatchObject({ artboard: { revision: 2 }, changedIds: [first.id] });

    const stale = await errorOf(
      service().update(artboard.id, 1, [{ id: second.id, type: 'removeBoard' }]),
    );
    expect(stale.code).toBe('conflict');
  });

  it('applies none of a batch when one op fails', async () => {
    const { artboard } = await createJourney();

    const error = await errorOf(
      service().update(artboard.id, 1, [
        { group: { kind: 'other', title: '其他' }, type: 'addGroup' },
        { id: 'nope', type: 'removeBoard' },
      ]),
    );

    expect(error).toMatchObject({ code: 'not_found', data: { opIndex: 1 } });
    const read = await service().read(artboard.id);
    expect(read.artboard.revision).toBe(1);
    expect(read.artboard.content.groups).toHaveLength(1);
  });

  it('moves the group and its siblings’ stored rects when a board moves left', async () => {
    const { artboard } = await createJourney();
    const [first] = artboard.content.boards;

    const { artboard: next } = await service().update(artboard.id, 1, [
      { id: first.id, patch: { x: -720 }, type: 'updateBoard' },
    ]);

    expect(next.content.groups[0].rect).toMatchObject({ w: 1440 + 640 + 96, x: -768 });
    expect(next.content.boards.map((b) => b.rect.x)).toEqual([-720, 720]);
  });

  it('keeps sibling page positions when a board lands above, changes group, or leaves', async () => {
    const { artboard } = await createJourney();
    const [empty, ingest] = artboard.content.boards;
    const journey = artboard.content.groups[0];

    const above = await service().update(artboard.id, 1, [
      {
        board: {
          groupId: journey.id,
          source: { kind: 'file', path: 'pages/empty.html' },
          title: 'top',
          x: 0,
          y: -700,
        },
        ref: 'top',
        type: 'addBoard',
      },
      { group: { kind: 'other', title: '其他' }, ref: 'x', type: 'addGroup' },
    ]);
    const at = (item: typeof above, id: string) =>
      item.artboard.content.boards.find((b) => b.id === id)!.rect;
    expect(above.artboard.content.groups[0].rect).toMatchObject({ x: -48, y: -844 });
    expect(at(above, empty.id)).toMatchObject({ x: 0, y: 0 });
    expect(at(above, ingest.id)).toMatchObject({ x: 720, y: 0 });

    const other = above.artboard.content.groups[1];
    expect(other.rect).toEqual({ h: 0, w: 0, x: 0, y: 0 });
    const top = above.artboard.content.boards.find((b) => b.title === 'top')!;
    const moved = await service().update(artboard.id, 2, [
      { id: top.id, patch: { groupId: other.id }, type: 'updateBoard' },
    ]);
    expect(moved.artboard.content.groups[0].rect).toMatchObject({ x: -48, y: -144 });
    expect(moved.artboard.content.groups[1].rect).toMatchObject({ x: -48, y: -844 });
    expect(at(moved, top.id)).toMatchObject({ x: 0, y: -700 });
    expect(at(moved, ingest.id)).toMatchObject({ x: 720, y: 0 });

    const emptied = await service().update(artboard.id, 3, [{ id: top.id, type: 'removeBoard' }]);
    expect(emptied.artboard.content.groups[1].rect).toEqual({ h: 0, w: 0, x: 0, y: 0 });
  });

  it('hides a board from another account on every entry point', async () => {
    const { artboard } = await createJourney(optionOps());
    const [round] = artboard.content.rounds;
    const [board] = artboard.content.boards;
    const thread = await service().addComment(artboard.id, { clientId: 'c1', content: 'hi' });
    await db.insert(users).values({ id: 'artboard_stranger' });
    const stranger = new ArtboardService(db, 'artboard_stranger', undefined, {
      fileStore,
      sources,
    });

    try {
      const attempts = [
        () => stranger.read(artboard.id),
        () => stranger.get(artboard.id),
        () => stranger.update(artboard.id, 1, [{ id: board.id, type: 'removeBoard' }]),
        () => stranger.chooseBoard(artboard.id, round.id, board.id),
        () => stranger.submitRound(artboard.id, round.id),
        () => stranger.listComments(artboard.id),
        () => stranger.addComment(artboard.id, { clientId: 'c2', content: 'x' }),
        () => stranger.replyComment(thread.id, { clientId: 'c3', content: 'x' }),
        () => stranger.resolveComment(thread.id),
        () => stranger.finalize(artboard.id, 1),
      ];
      for (const attempt of attempts) expect((await errorOf(attempt())).code).toBe('not_found');
    } finally {
      await db.delete(users).where(eq(users.id, 'artboard_stranger'));
    }
  });

  it('refuses a comment or reply with no text', async () => {
    const { artboard } = await createJourney();
    const thread = await service().addComment(artboard.id, { clientId: 'c1', content: 'hi' });

    const blank = await errorOf(
      service().addComment(artboard.id, { clientId: 'c2', content: '  ' }),
    );
    expect(blank.code).toBe('invalid');
    const reply = await errorOf(service().replyComment(thread.id, { content: '' }));
    expect(reply.code).toBe('invalid');
  });

  it('shows the new hash once a board file is rewritten', async () => {
    const { artboard } = await createJourney();

    await service().writeFiles(artboard.id, {
      edits: [{ newText: '新的空项目', oldText: '空项目', path: 'pages/empty.html' }],
    });

    const read = await service().read(artboard.id);
    expect(read.artboard.content.boards[0].source).toEqual({
      hash: sha(emptyHtml.replace('空项目', '新的空项目')),
      kind: 'file',
      path: 'pages/empty.html',
    });
  });

  it('moves the stamp viewers watch on a file-only write, without bumping the revision', async () => {
    const { artboard } = await createJourney();
    const before = await service().getRevision(artboard.id);

    await service().writeFiles(artboard.id, {
      edits: [{ newText: '新的空项目', oldText: '空项目', path: 'pages/empty.html' }],
    });
    const after = await service().getRevision(artboard.id);

    expect(after.revision).toBe(before.revision);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it('deletes a file a board shows; the board then shows it as missing', async () => {
    const { artboard } = await createJourney();

    await service().writeFiles(artboard.id, { deletes: ['pages/empty.html'] });

    const { artboard: after } = await service().read(artboard.id);
    expect(after.content.boards[0].source).toEqual({
      hash: null,
      kind: 'file',
      path: 'pages/empty.html',
    });
    expect((await service().listFiles(artboard.id)).map((file) => file.path)).toEqual([
      'pages/ingest.html',
    ]);
  });

  it('removes a board and its file in one update', async () => {
    const { artboard } = await createJourney();
    const [first] = artboard.content.boards;

    await service().update(artboard.id, 1, [{ id: first.id, type: 'removeBoard' }], {
      deletes: ['pages/empty.html'],
    });

    expect((await service().listFiles(artboard.id)).map((file) => file.path)).toEqual([
      'pages/ingest.html',
    ]);
  });

  it('keeps one journey, checks only on journey boards, and options inside a round', async () => {
    const { artboard } = await createJourney();
    const id = artboard.id;

    const second = await errorOf(
      service().update(id, 1, [{ group: { kind: 'journey', title: 'B' }, type: 'addGroup' }]),
    );
    expect(second.code).toBe('invalid');

    const check = await errorOf(
      service().update(id, 1, [
        { group: { kind: 'references', title: '参考' }, ref: 'r', type: 'addGroup' },
        {
          board: {
            expected: '看到',
            groupId: 'r',
            source: { kind: 'file', path: 'pages/empty.html' },
            title: 'x',
            x: 0,
            y: 900,
          },
          type: 'addBoard',
        },
      ]),
    );
    expect(check).toMatchObject({ code: 'invalid', data: { opIndex: 1 } });

    const loose = await errorOf(
      service().update(id, 1, [
        { group: { kind: 'options', title: '方案' }, ref: 'o', type: 'addGroup' },
        fileBoard('a', 'pages/empty.html', 0, 'o'),
      ]),
    );
    expect(loose).toMatchObject({ code: 'invalid', data: { opIndex: 1 } });

    const decision = await errorOf(
      service().update(id, 1, [
        {
          board: {
            groupId: artboard.content.groups[0].id,
            source: { kind: 'file', path: 'pages/empty.html' },
            title: '付费？',
            type: 'decision',
            x: 0,
            y: 0,
          },
          type: 'addBoard',
        },
      ]),
    );
    expect(decision.code).toBe('invalid');
  });
});

describe('ArtboardService rounds', () => {
  it('records the recommendation, lets the user pick, and submits the round', async () => {
    const { artboard } = await createJourney(optionOps());
    const [round] = artboard.content.rounds;
    const options = artboard.content.boards.filter((b) => b.roundId === round.id);
    expect(round).toMatchObject({ recommendedBoardId: options[0].id, status: 'open' });

    const chosen = await service().chooseBoard(artboard.id, round.id, options[1].id);
    expect(chosen.artboard.content.rounds[0].chosenBoardId).toBe(options[1].id);
    expect(chosen.artboard.revision).toBe(1);

    const submitted = await service().submitRound(artboard.id, round.id);
    expect(submitted.artboard.content.rounds[0]).toMatchObject({
      chosenBoardId: options[1].id,
      status: 'submitted',
    });

    const late = await errorOf(service().chooseBoard(artboard.id, round.id, options[0].id));
    expect(late.code).toBe('locked');
    const removal = await errorOf(
      service().update(artboard.id, 1, [{ id: options[1].id, type: 'removeBoard' }]),
    );
    expect(removal.code).toBe('locked');
  });

  it('keeps a draft pick from the agent-facing read until the round is submitted', async () => {
    const { artboard } = await createJourney(optionOps());
    const [round] = artboard.content.rounds;
    const options = artboard.content.boards.filter((b) => b.roundId === round.id);
    await service().chooseBoard(artboard.id, round.id, options[1].id);

    expect((await service().read(artboard.id)).artboard.content.rounds[0].chosenBoardId).toBeNull();
    expect((await service().get(artboard.id)).artboard.content.rounds[0].chosenBoardId).toBe(
      options[1].id,
    );

    await service().submitRound(artboard.id, round.id);
    expect((await service().read(artboard.id)).artboard.content.rounds[0].chosenBoardId).toBe(
      options[1].id,
    );
  });

  it('answers not_found for an id that is not a row id', async () => {
    const { artboard } = await createJourney(optionOps());
    const [round] = artboard.content.rounds;

    const pick = await errorOf(service().chooseBoard(artboard.id, round.id, 'login'));
    expect(pick.code).toBe('not_found');
    const submit = await errorOf(service().submitRound(artboard.id, 'round-1'));
    expect(submit.code).toBe('not_found');
    const reply = await errorOf(
      service().replyComment('thread-1', { clientId: 'c1', content: 'ok' }),
    );
    expect(reply.code).toBe('not_found');
    const resolve = await errorOf(service().resolveComment('thread-1'));
    expect(resolve.code).toBe('not_found');
    const comment = await errorOf(
      service().addComment(artboard.id, { boardId: 'login', clientId: 'c2', content: 'hi' }),
    );
    expect(comment.code).toBe('not_found');
  });

  it('submits all open rounds in one call and reports how many', async () => {
    const { artboard } = await createJourney([
      ...optionOps(),
      { ref: 'r2', round: { title: '命名' }, type: 'addRound' },
      { group: { kind: 'options', title: '命名方案' }, ref: 'o2', type: 'addGroup' },
      {
        board: {
          groupId: 'o2',
          recommended: true,
          roundId: 'r2',
          source: { kind: 'file', path: 'pages/empty.html' },
          title: 'N1',
          x: 0,
          y: 1400,
        },
        type: 'addBoard',
      },
    ]);

    const result = await service().submitOpenRounds(artboard.id);

    expect(result.submitted).toBe(2);
    expect(result.artboard.content.rounds.every((round) => round.status === 'submitted')).toBe(
      true,
    );
    expect((await service().submitOpenRounds(artboard.id)).submitted).toBe(0);
  });

  it('keeps one round per options group', async () => {
    const { artboard } = await createJourney(optionOps());
    const [round] = artboard.content.rounds;
    const group = artboard.content.groups.find((g) => g.kind === 'options')!;
    const option = (ref: string, groupId: string, roundId: string, y: number): ArtboardOp => ({
      board: {
        groupId,
        roundId,
        source: { kind: 'file', path: 'pages/empty.html' },
        title: ref,
        x: 0,
        y,
      },
      type: 'addBoard',
    });

    const split = await errorOf(
      service().update(artboard.id, artboard.revision, [
        { group: { kind: 'options', title: '另一组' }, ref: 'o2', type: 'addGroup' },
        option('C', 'o2', round.id, 1400),
      ]),
    );
    expect(split.code).toBe('invalid');

    const mixed = await errorOf(
      service().update(artboard.id, artboard.revision, [
        { ref: 'r2', round: { title: '命名' }, type: 'addRound' },
        option('D', group.id, 'r2', 1400),
      ]),
    );
    expect(mixed.code).toBe('invalid');
  });

  it('refuses a round of another board', async () => {
    const { artboard } = await createJourney(optionOps());
    const other = await service().create({ files: baseFiles, title: '另一块' }, context);

    const error = await errorOf(
      service().submitRound(other.artboard.id, artboard.content.rounds[0].id),
    );
    expect(error.code).toBe('not_found');
  });
});

describe('ArtboardService comments', () => {
  it('threads a user comment with replies and resolves it', async () => {
    const { artboard } = await createJourney();
    const [board] = artboard.content.boards;

    const thread = await service().addComment(artboard.id, {
      boardId: board.id,
      clientId: 'c1',
      content: '这里要不要空状态？',
    });
    await service().replyComment(thread.id, { clientId: 'c2', content: '要' });

    const [listed] = await service().listComments(artboard.id);
    expect(listed).toMatchObject({
      authorUserId: userId,
      boardId: board.id,
      pageId: board.pageId,
      replies: [{ content: '要' }],
      resolvedAt: null,
    });

    const resolved = await service().resolveComment(thread.id);
    expect(resolved.resolvedAt).toBeInstanceOf(Date);
    expect((await service().reopenComment(thread.id)).resolvedAt).toBeNull();
    expect((await service().read(artboard.id)).artboard.revision).toBe(1);
  });
});

describe('ArtboardService agent questions', () => {
  const agentId = 'agt_artboard_service';
  const asAgent = () =>
    new ArtboardService(db, userId, undefined, { context: { agentId }, fileStore, sources });

  beforeEach(async () => {
    await db.insert(agents).values({ id: agentId, userId });
  });

  it('opens a question thread that shows on the board until it is resolved', async () => {
    const { artboard } = await createJourney();
    const [board] = artboard.content.boards;

    const question = await asAgent().askQuestion(artboard.id, {
      boardId: board.id,
      content: '这一步能跳过吗？',
    });

    expect((await service().read(artboard.id)).artboard.content.questions).toEqual([
      {
        answered: false,
        boardId: board.id,
        content: '这一步能跳过吗？',
        groupId: null,
        id: question.id,
        pageId: board.pageId,
      },
    ]);
    await service().replyComment(question.id, { clientId: 'c1', content: '能' });
    expect((await service().read(artboard.id)).artboard.content.questions[0].answered).toBe(true);
    await service().resolveComment(question.id);
    expect((await service().read(artboard.id)).artboard.content.questions).toEqual([]);
  });

  it('refuses a question outside an agent run', async () => {
    const { artboard } = await createJourney();
    expect(() => service().askQuestion(artboard.id, { content: '？' })).toThrow(
      ArtboardServiceError,
    );
  });

  it('hands unresolved threads to the agent and marks them delivered', async () => {
    const { artboard } = await createJourney();
    const thread = await service().addComment(artboard.id, { clientId: 'c1', content: '太挤了' });
    await asAgent().replyComment(thread.id, { content: '已拉开间距' });

    const taken = await asAgent().takeUndeliveredComments(artboard.id);
    expect(taken).toMatchObject([
      { content: '太挤了', replies: [{ authorAgentId: agentId, content: '已拉开间距' }] },
    ]);
    const rows = await db
      .select({ deliveredAt: artboardComments.deliveredAt })
      .from(artboardComments)
      .where(eq(artboardComments.artboardId, artboard.id));
    expect(rows.every((row) => row.deliveredAt instanceof Date)).toBe(true);
  });
});

describe('ArtboardService.finalize', () => {
  const checks = (refs: string[]): ArtboardOp[] =>
    refs.map((boardId) => ({ boardId, expected: `看到 ${boardId}`, type: 'setCheck' }));

  it('lists what is missing before it will finalize', async () => {
    const { artboard } = await createJourney(optionOps());
    const [first, second] = artboard.content.boards;

    const error = await errorOf(service().finalize(artboard.id, artboard.revision));
    expect(error.code).toBe('finalize_blocked');
    expect(error.data.issues).toEqual([
      { boardId: first.id, code: 'missing_check' },
      { boardId: second.id, code: 'missing_check' },
      { code: 'open_round', roundId: artboard.content.rounds[0].id },
    ]);
  });

  it('publishes the journey as an acceptance flow once, and locks it', async () => {
    const created = await createJourney(checks(['empty', 'ingest']));

    expect(created.artboard.taskId).toBeNull();

    const result = await service().finalize(created.artboard.id, created.artboard.revision);
    expect(result.artboard).toMatchObject({
      acceptanceId: result.acceptanceId,
      phase: 'finalized',
      revision: 2,
    });
    // The task is created on finalize, in the board's project, to accept against.
    const [task] = await db.select().from(tasks).where(eq(tasks.id, result.artboard.taskId!));
    expect(task).toMatchObject({ name: created.artboard.title, projectId });
    const [entry, next] = result.artboard.content.boards;
    const [edge] = result.artboard.content.edges;
    const [flow] = await db
      .select()
      .from(acceptanceFlows)
      .where(eq(acceptanceFlows.acceptanceId, result.acceptanceId));
    const nodes = await db
      .select()
      .from(acceptanceFlowNodes)
      .where(eq(acceptanceFlowNodes.flowId, flow.id));
    expect(nodes.map((node) => node.id).sort()).toEqual([entry.flowNodeId, next.flowNodeId].sort());
    const flowEdges = await db
      .select()
      .from(acceptanceFlowEdges)
      .where(eq(acceptanceFlowEdges.flowId, flow.id));
    expect(flowEdges).toMatchObject([{ id: edge.flowEdgeId, trigger: '点接入' }]);

    const again = await service().finalize(created.artboard.id, 1);
    expect(again.acceptanceId).toBe(result.acceptanceId);
    expect(again.artboard.revision).toBe(2);

    const locked = await errorOf(
      service().update(created.artboard.id, 2, [
        { id: entry.id, patch: { title: '改名' }, type: 'updateBoard' },
      ]),
    );
    expect(locked.code).toBe('locked');
    const moved = await service().update(created.artboard.id, 2, [
      { id: entry.id, patch: { x: -40 }, type: 'updateBoard' },
    ]);
    expect(moved.artboard.revision).toBe(3);
  });

  it('leaves one task and accepts against it when two finalizes race on a taskless board', async () => {
    const created = await createJourney(checks(['empty', 'ingest']));
    const { id, revision } = created.artboard;

    const results = await Promise.allSettled([
      service().finalize(id, revision),
      service().finalize(id, revision),
    ]);

    const won = results.find((r) => r.status === 'fulfilled');
    expect(won).toBeDefined();
    const board = (await service().get(id)).artboard;
    const made = await db.select().from(tasks).where(eq(tasks.createdByUserId, userId));
    expect(made.map((t) => t.id)).toEqual([board.taskId]);
    const [acceptance] = await db
      .select()
      .from(acceptances)
      .where(eq(acceptances.id, board.acceptanceId!));
    expect(acceptance).toMatchObject({ subjectId: board.taskId, subjectType: 'task' });
  });

  it('keeps the files of a finalized journey, while other files stay writable', async () => {
    const created = await createJourney(checks(['empty', 'ingest']));
    const { artboard } = await service().finalize(created.artboard.id, created.artboard.revision);

    const edit = await errorOf(
      service().writeFiles(artboard.id, {
        edits: [{ newText: '改了', oldText: '空项目', path: 'pages/empty.html' }],
      }),
    );
    const viaUpdate = await errorOf(
      service().update(artboard.id, artboard.revision, [], {
        writes: [{ content: '<p>new</p>', path: 'pages/ingest.html' }],
      }),
    );
    expect(edit.code).toBe('locked');
    expect(edit.message).toContain('pages/empty.html');
    expect(viaUpdate.code).toBe('locked');

    const notes = await service().writeFiles(artboard.id, {
      writes: [{ content: '<p>notes</p>', path: 'pages/notes.html' }],
    });
    expect(notes.files).toEqual(['pages/notes.html']);
  });

  it('collapses a decision board into conditioned edges between the screens around it', async () => {
    const created = await service().create(
      {
        files: baseFiles,
        ops: [
          { group: { kind: 'journey', title: '付费' }, ref: 'j', type: 'addGroup' },
          fileBoard('cart', 'pages/empty.html', 0),
          {
            board: { groupId: 'j', title: '已付费？', type: 'decision', x: 720, y: 0 },
            ref: 'paid',
            type: 'addBoard',
          },
          fileBoard('done', 'pages/ingest.html', 1440),
          { edge: { from: 'cart', label: '点结算', to: 'paid' }, type: 'addEdge' },
          { edge: { condition: '已付费', from: 'paid', label: '是', to: 'done' }, type: 'addEdge' },
          ...checks(['cart', 'done']),
        ],
        title: '付费',
      },
      context,
    );

    const result = await service().finalize(created.artboard.id, 1);
    const [flow] = await db
      .select()
      .from(acceptanceFlows)
      .where(eq(acceptanceFlows.acceptanceId, result.acceptanceId));
    const nodes = await db
      .select()
      .from(acceptanceFlowNodes)
      .where(eq(acceptanceFlowNodes.flowId, flow.id));
    const flowEdges = await db
      .select()
      .from(acceptanceFlowEdges)
      .where(eq(acceptanceFlowEdges.flowId, flow.id));

    const boards = result.artboard.content.boards;
    expect(nodes).toHaveLength(2);
    expect(boards.find((b) => b.type === 'decision')?.flowNodeId).toBeNull();
    expect(flowEdges).toMatchObject([
      {
        condition: '已付费',
        sourceNodeId: boards[0].flowNodeId,
        targetNodeId: boards[2].flowNodeId,
        trigger: '点结算',
      },
    ]);
  });
});

describe('ArtboardService snapshots', () => {
  const styledHtml =
    '<!doctype html><link rel="stylesheet" href="../styles/app.css"><img src="hero.png"><body>首页</body>';
  const css = 'body{background:url("../images/bg.png")}';
  const webp = new Uint8Array([82, 73, 70, 70]);

  const createStyled = async () => {
    const created = await service().create(
      {
        files: {
          writes: [
            { content: styledHtml, path: 'pages/home.html' },
            { content: css, path: 'styles/app.css' },
            {
              base64: Buffer.from(webp).toString('base64'),
              path: '.snapshots/pages/home.html.390x844.webp',
            },
          ],
        },
        ops: [
          { group: { kind: 'journey', title: '首页' }, ref: 'j', type: 'addGroup' },
          {
            board: {
              groupId: 'j',
              h: 844,
              source: { kind: 'file', path: 'pages/home.html' },
              title: '首页',
              w: 390,
              x: 0,
              y: 0,
            },
            type: 'addBoard',
          },
        ],
        title: '截图',
      },
      context,
    );
    return created.artboard.id;
  };

  const boardOf = async (id: string) => (await service().get(id)).artboard.content.boards[0];

  it('has no snapshot until one is recorded', async () => {
    const board = await boardOf(await createStyled());

    expect(board.snapshot).toBeNull();
    expect(board.dynamic).toBe(false);
  });

  it('records a snapshot per page and width, fingerprinted with what the page loads', async () => {
    const id = await createStyled();
    const before = (await service().get(id)).artboard.revision;

    await service().recordSnapshots(id, [
      {
        dynamic: true,
        h: 1200,
        path: '.snapshots/pages/home.html.390x844.webp',
        source: 'pages/home.html',
        vh: 844,
        w: 390,
      },
    ]);

    const { artboard } = await service().get(id);
    expect(artboard.revision).toBe(before);
    expect(artboard.content.boards[0]).toMatchObject({
      dynamic: true,
      snapshot: { h: 1200, path: '.snapshots/pages/home.html.390x844.webp', stale: false, w: 390 },
    });
  });

  it('goes stale when the page, its stylesheet, an image the stylesheet loads, or a missing image changes', async () => {
    const record = async (id: string) =>
      service().recordSnapshots(id, [
        {
          dynamic: false,
          h: 844,
          path: '.snapshots/pages/home.html.390x844.webp',
          source: 'pages/home.html',
          vh: 844,
          w: 390,
        },
      ]);

    for (const write of [
      { content: `${styledHtml}<p>改了</p>`, path: 'pages/home.html' },
      { content: 'body{color:red}', path: 'styles/app.css' },
      { base64: Buffer.from(webp).toString('base64'), path: 'images/bg.png' },
      { base64: Buffer.from(webp).toString('base64'), path: 'pages/hero.png' },
    ]) {
      const id = await createStyled();
      await record(id);
      expect((await boardOf(id)).snapshot?.stale).toBe(false);

      await service().writeFiles(id, { writes: [write] });

      expect((await boardOf(id)).snapshot?.stale, write.path).toBe(true);
    }
  });

  it('ignores unrelated files, and matches only the viewport it was taken at', async () => {
    const id = await createStyled();
    await service().recordSnapshots(id, [
      {
        dynamic: false,
        h: 844,
        path: '.snapshots/pages/home.html.390x844.webp',
        source: 'pages/home.html',
        vh: 844,
        w: 390,
      },
    ]);
    await service().writeFiles(id, {
      writes: [{ content: '<p>别的</p>', path: 'pages/other.html' }],
    });
    expect((await boardOf(id)).snapshot?.stale).toBe(false);

    for (const patch of [{ h: 700 }, { h: 844, w: 430 }]) {
      const { artboard } = await service().get(id);
      await service().update(id, artboard.revision, [
        { id: artboard.content.boards[0].id, patch, type: 'updateBoard' },
      ]);
      expect((await boardOf(id)).snapshot, JSON.stringify(patch)).toBeNull();
    }
  });

  it('refuses a snapshot file that was not written, or a page that does not exist', async () => {
    const id = await createStyled();

    const missingShot = await errorOf(
      service().recordSnapshots(id, [
        {
          dynamic: false,
          h: 844,
          path: '.snapshots/pages/none.html.390x844.webp',
          source: 'pages/home.html',
          vh: 844,
          w: 390,
        },
      ]),
    );
    const outside = await errorOf(
      service().recordSnapshots(id, [
        {
          dynamic: false,
          h: 844,
          path: 'styles/app.css',
          source: 'pages/home.html',
          vh: 844,
          w: 390,
        },
      ]),
    );
    const missingPage = await errorOf(
      service().recordSnapshots(id, [
        {
          dynamic: false,
          h: 844,
          path: '.snapshots/pages/home.html.390x844.webp',
          source: 'pages/gone.html',
          vh: 844,
          w: 390,
        },
      ]),
    );

    expect([missingShot.code, outside.code, missingPage.code]).toEqual([
      'invalid',
      'invalid',
      'not_found',
    ]);
  });
});

import type { ArtboardCommentThreadView } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { ArtboardToolService, ArtboardToolSnapshot } from '../types';
import { ArtboardExecutionRuntime } from './index';

const snapshot = (overrides: Partial<ArtboardToolSnapshot> = {}): ArtboardToolSnapshot => ({
  content: {
    boards: [
      {
        expected: '看到接入入口',
        flowNodeId: null,
        groupId: 'abg_1',
        id: 'brd-1',
        pageId: 'abp_1',
        rect: { h: 400, w: 640, x: 0, y: 0 },
        roundId: null,
        source: { hash: 'a1b2c3d4e5f6a7b8', kind: 'file', path: 'pages/empty.html' },
        title: '空项目',
        type: 'html',
      },
    ],
    edges: [],
    groups: [
      {
        desc: '',
        id: 'abg_1',
        kind: 'journey',
        pageId: 'abp_1',
        rect: { h: 592, w: 736, x: -48, y: -144 },
        title: '旅程',
      },
    ],
    pages: [{ id: 'abp_1', name: 'Page 1', sortOrder: 0 }],
    questions: [],
    rounds: [],
  },
  description: '首次进入',
  id: 'art_1',
  phase: 'discuss',
  projectId: 'prj_1',
  revision: 1,
  taskId: 'task_1',
  title: '新用户首次进入项目',
  ...overrides,
});

const service = (overrides: Partial<ArtboardToolService> = {}): ArtboardToolService => ({
  askQuestion: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  listComments: vi.fn(),
  read: vi.fn(),
  readFile: vi.fn(),
  replyComment: vi.fn(),
  resolveComment: vi.fn(),
  update: vi.fn(),
  writeFiles: vi.fn(),
  ...overrides,
});

const thread = (overrides: Partial<ArtboardCommentThreadView> = {}): ArtboardCommentThreadView => ({
  anchor: null,
  authorAgentId: null,
  authorUserId: 'user_1',
  boardId: 'brd-1',
  content: '按钮太小了',
  createdAt: new Date('2026-11-13T00:00:00.000Z'),
  groupId: null,
  id: 'cmt-1',
  pageId: 'abp_1',
  replies: [],
  resolvedAt: null,
  stale: false,
  unread: false,
  ...overrides,
});

describe('ArtboardExecutionRuntime', () => {
  it('reports the new board in state and asks for its Work', async () => {
    const create = vi.fn().mockResolvedValue({
      artboard: snapshot(),
      changedIds: ['abg_1', 'brd-1'],
      changedPaths: [],
      ok: true,
      task: { identifier: 'PRJ-3' },
    });
    const onWorkRegistration = vi.fn();
    const result = await new ArtboardExecutionRuntime(service({ create })).createArtboard(
      { title: '新用户首次进入项目' },
      { onWorkRegistration },
    );

    expect(result.success).toBe(true);
    expect(result.state).toEqual({
      artboardId: 'art_1',
      boardCount: 1,
      changedIds: ['abg_1', 'brd-1'],
      groupCount: 1,
      phase: 'discuss',
      revision: 1,
      title: '新用户首次进入项目',
    });
    expect(result.content).toContain('art_1');
    expect(result.content).toContain('PRJ-3');
    expect(result.content).toContain('1 groups · 1 boards');
    expect(onWorkRegistration).toHaveBeenCalledWith({
      action: 'register',
      artboard: {
        artboardId: 'art_1',
        changeType: 'created',
        description: '首次进入',
        projectId: 'prj_1',
        title: '新用户首次进入项目',
        toolName: 'createArtboard',
      },
      type: 'artboard',
    });
  });

  it('turns a stale revision into a hint to read again, and registers nothing', async () => {
    const update = vi.fn().mockResolvedValue({
      code: 'conflict',
      message: 'The board changed since you read it.',
      ok: false,
    });
    const result = await new ArtboardExecutionRuntime(service({ update })).updateArtboard({
      id: 'art_1',
      ops: [],
      revision: 1,
    });

    expect(result.success).toBe(false);
    expect(result.content).toContain('readArtboard');
    expect(result.error).toMatchObject({ type: 'conflict' });
  });

  it('reports what an update changed and registers the new Work version', async () => {
    const update = vi.fn().mockResolvedValue({
      artboard: snapshot({ revision: 2 }),
      changedIds: ['brd-1'],
      changedPaths: [],
      ok: true,
    });
    const onWorkRegistration = vi.fn();
    const result = await new ArtboardExecutionRuntime(service({ update })).updateArtboard(
      {
        id: 'art_1',
        ops: [{ id: 'brd-1', patch: { x: 10 }, type: 'updateBoard' }],
        revision: 1,
      },
      { onWorkRegistration },
    );

    expect(result.state).toMatchObject({ boardCount: 1, changedIds: ['brd-1'], revision: 2 });
    expect(result.content).toContain('Changed: brd-1');
    expect(result.repeatSignal).toBeUndefined();
    expect(onWorkRegistration).toHaveBeenCalledWith({
      action: 'register',
      artboard: {
        artboardId: 'art_1',
        changeType: 'updated',
        description: '首次进入',
        projectId: 'prj_1',
        title: '新用户首次进入项目',
        toolName: 'updateArtboard',
      },
      type: 'artboard',
    });
  });

  it('registers nothing and emits a noop repeatSignal when an update changes nothing', async () => {
    const update = vi.fn().mockResolvedValue({
      artboard: snapshot({ revision: 2 }),
      changedIds: [],
      changedPaths: [],
      ok: true,
    });
    const onWorkRegistration = vi.fn();
    const result = await new ArtboardExecutionRuntime(service({ update })).updateArtboard(
      { id: 'art_1', ops: [], revision: 1 },
      { onWorkRegistration },
    );

    expect(result.success).toBe(true);
    expect(result.content).toContain('Changed: nothing');
    expect(result.repeatSignal).toEqual({
      effect: 'noop',
      hint: expect.stringContaining('already matched the current board state'),
    });
    expect(onWorkRegistration).not.toHaveBeenCalled();
  });

  it('puts the card under a reply that only changed files, once per run', async () => {
    const board = snapshot({ revision: 2 });
    const onWorkRegistration = vi.fn();
    const runtime = new ArtboardExecutionRuntime(
      service({
        update: vi.fn().mockResolvedValue({
          artboard: board,
          changedIds: [],
          changedPaths: ['pages/empty.html'],
          ok: true,
        }),
        writeFiles: vi
          .fn()
          .mockResolvedValueOnce({ artboard: board, ok: true, paths: ['pages/empty.html'] })
          .mockResolvedValueOnce({ artboard: board, ok: true, paths: [] }),
      }),
    );
    const files = { edits: [{ newText: 'b', oldText: 'a', path: 'pages/empty.html' }] };

    const updated = await runtime.updateArtboard(
      { files, id: 'art_1', ops: [], revision: 1 },
      { onWorkRegistration },
    );
    const written = await runtime.writeArtboardFiles(
      { ...files, id: 'art_1' },
      { onWorkRegistration },
    );
    const writtenNoop = await runtime.writeArtboardFiles(
      { ...files, id: 'art_1' },
      { onWorkRegistration },
    );

    expect(updated.content).toContain('Changed: pages/empty.html');
    expect(updated.repeatSignal).toBeUndefined();
    expect(written.repeatSignal).toBeUndefined();
    expect(writtenNoop.repeatSignal).toEqual({
      effect: 'noop',
      hint: expect.stringContaining('already matched their current content'),
    });
    expect(onWorkRegistration.mock.calls.map(([intent]) => intent.artboard)).toEqual([
      expect.objectContaining({ oncePerRun: true, toolName: 'updateArtboard' }),
      expect.objectContaining({ oncePerRun: true, toolName: 'writeArtboardFiles' }),
    ]);
  });

  it('reads the board with the file each board shows and the artboard files', async () => {
    const read = vi.fn().mockResolvedValue({
      artboard: snapshot(),
      files: [
        { hash: 'a1b2c3d4e5f6a7b8', path: 'pages/empty.html', size: 2048 },
        { hash: 'ffeeddccbbaa0099', path: 'shared.css', size: 120 },
      ],
      ok: true,
    });
    const result = await new ArtboardExecutionRuntime(service({ read })).readArtboard({
      id: 'art_1',
    });

    expect(result.success).toBe(true);
    expect(result.content).toContain('revision 1');
    expect(result.content).toContain('- abp_1 "Page 1"');
    expect(result.content).toContain(
      '- brd-1 on abp_1 in abg_1 "空项目" at (0, 0) 640×400 file pages/empty.html check: 看到接入入口',
    );
    expect(result.content).toContain('Files:\n- pages/empty.html 2048 B\n- shared.css 120 B');
  });

  it('tells the agent which boards point at a file not written yet', async () => {
    const base = snapshot();
    const read = vi.fn().mockResolvedValue({
      artboard: {
        ...base,
        content: {
          ...base.content,
          boards: [
            {
              ...base.content.boards[0],
              source: { hash: null, kind: 'file', path: 'pages/empty.html' },
            },
          ],
        },
      },
      files: [],
      ok: true,
    });
    const result = await new ArtboardExecutionRuntime(service({ read })).readArtboard({
      id: 'art_1',
    });

    expect(result.content).toContain('file pages/empty.html (missing: write it)');
  });

  it('writes artboard files and reports what changed', async () => {
    const writeFiles = vi
      .fn()
      .mockResolvedValue({ artboard: snapshot(), ok: true, paths: ['pages/empty.html'] });
    const result = await new ArtboardExecutionRuntime(service({ writeFiles })).writeArtboardFiles({
      edits: [{ newText: 'b', oldText: 'a', path: 'pages/empty.html' }],
      id: 'art_1',
    });

    expect(writeFiles).toHaveBeenCalledWith({
      edits: [{ newText: 'b', oldText: 'a', path: 'pages/empty.html' }],
      id: 'art_1',
    });
    expect(result.success).toBe(true);
    expect(result.content).toBe('Saved 1 file on artboard art_1: pages/empty.html.');
    expect(result.state).toEqual({ artboardId: 'art_1', paths: ['pages/empty.html'] });
  });

  it('reads one artboard file as text', async () => {
    const readFile = vi.fn().mockResolvedValue({
      content: '<h1>空项目</h1>',
      contentType: 'text/html; charset=utf-8',
      ok: true,
      path: 'pages/empty.html',
      size: 18,
    });
    const result = await new ArtboardExecutionRuntime(service({ readFile })).readArtboardFile({
      id: 'art_1',
      path: 'pages/empty.html',
    });

    expect(result.content).toBe('<h1>空项目</h1>');
    expect(result.state).toEqual({ path: 'pages/empty.html' });
  });

  it('hands over an image file: to the model as an image, to other tools as a file id and link', async () => {
    const image = { fileId: 'file_1', mediaType: 'image/webp', url: 'https://app.test/f/file_1' };
    const readFile = vi.fn().mockResolvedValue({
      content: null,
      contentType: 'image/webp',
      image,
      ok: true,
      path: 'img/sheet.webp',
      size: 2048,
    });
    const result = await new ArtboardExecutionRuntime(service({ readFile })).readArtboardFile({
      id: 'art_1',
      path: 'img/sheet.webp',
    });

    expect(result.success).toBe(true);
    expect(result.state).toEqual({ images: [image], path: 'img/sheet.webp' });
    expect(result.content).toContain('file_1');
    expect(result.content).toContain('https://app.test/f/file_1');
  });

  it('names the way to save a binary file it cannot show', async () => {
    const readFile = vi.fn().mockResolvedValue({
      content: null,
      contentType: 'font/woff2',
      ok: true,
      path: 'fonts/a.woff2',
      size: 512,
    });
    const result = await new ArtboardExecutionRuntime(service({ readFile })).readArtboardFile({
      id: 'art_1',
      path: 'fonts/a.woff2',
    });

    expect(result.content).toContain('fonts/a.woff2 (font/woff2, 512 B) is binary');
    expect(result.content).toContain('lh artboard file read art_1 fonts/a.woff2 --output <file>');
    expect(result.state).toEqual({ path: 'fonts/a.woff2' });
  });

  it('reads a round with its recommendation and the user’s choice, and a decision branch', async () => {
    const base = snapshot().content;
    const option = { ...base.boards[0], expected: null, groupId: 'abg_2', roundId: 'rnd-1' };
    const read = vi.fn().mockResolvedValue({
      artboard: snapshot({
        content: {
          ...base,
          boards: [
            base.boards[0],
            { ...option, id: 'opt-a', title: '方案 A' },
            { ...option, id: 'opt-b', title: '方案 B' },
            {
              ...base.boards[0],
              expected: null,
              id: 'dec-1',
              source: null,
              title: '已付费？',
              type: 'decision',
            },
          ],
          edges: [
            {
              condition: '已付费',
              flowEdgeId: null,
              from: 'dec-1',
              id: 'edg-1',
              isDefault: true,
              label: '点「继续」',
              to: 'brd-1',
            },
          ],
          questions: [
            {
              answered: false,
              boardId: 'brd-1',
              content: '能跳过吗？',
              groupId: null,
              id: 'cmt-9',
              pageId: 'abp_1',
            },
          ],
          rounds: [
            {
              batchId: null,
              chosenBoardId: 'opt-b',
              id: 'rnd-1',
              pageId: 'abp_1',
              recommendedBoardId: 'opt-a',
              status: 'submitted',
              title: '布局',
            },
          ],
        },
      }),
      files: [],
      ok: true,
    });
    const result = await new ArtboardExecutionRuntime(service({ read })).readArtboard({
      id: 'art_1',
    });

    expect(result.content).toContain(
      '- rnd-1 on abp_1 "布局" · submitted · recommended opt-a · chosen opt-b',
    );
    expect(result.content).toContain('- opt-a on abp_1 in abg_2 round rnd-1 "方案 A"');
    expect(result.content).toContain('"已付费？" at (0, 0) 640×400 decision');
    expect(result.content).toContain('- edg-1 dec-1 → brd-1 "点「继续」" if: 已付费 (default)');
    expect(result.content).toContain('- cmt-9 on board brd-1: 能跳过吗？');
  });

  it('lists comment threads with their replies and where they sit', async () => {
    const listComments = vi.fn().mockResolvedValue({
      ok: true,
      threads: [
        thread({
          replies: [
            {
              authorAgentId: 'agt_1',
              authorUserId: null,
              content: '改成 44px',
              createdAt: new Date('2026-11-13T00:01:00.000Z'),
              id: 'cmt-2',
            },
          ],
        }),
      ],
    });
    const result = await new ArtboardExecutionRuntime(
      service({ listComments }),
    ).listArtboardComments({ id: 'art_1' });

    expect(listComments).toHaveBeenCalledWith({ id: 'art_1' });
    expect(result.content).toContain('- cmt-1 on board brd-1 · user: 按钮太小了');
    expect(result.content).toContain('  - cmt-2 · agent: 改成 44px');
    expect(result.state).toEqual({ artboardId: 'art_1', threadCount: 1 });
  });

  it('says so when no thread is open', async () => {
    const listComments = vi.fn().mockResolvedValue({ ok: true, threads: [] });
    const result = await new ArtboardExecutionRuntime(
      service({ listComments }),
    ).listArtboardComments({ id: 'art_1' });

    expect(result.success).toBe(true);
    expect(result.content).toBe('No unresolved comments on artboard art_1.');
  });

  it('replies to, resolves and opens threads through the service', async () => {
    const replyComment = vi.fn().mockResolvedValue({ commentId: 'cmt-3', ok: true });
    const resolveComment = vi.fn().mockResolvedValue({ commentId: 'cmt-1', ok: true });
    const askQuestion = vi.fn().mockResolvedValue({ commentId: 'cmt-4', ok: true });
    const runtime = new ArtboardExecutionRuntime(
      service({ askQuestion, replyComment, resolveComment }),
    );

    const reply = await runtime.replyArtboardComment({ commentId: 'cmt-1', content: '已改' });
    const resolved = await runtime.resolveArtboardComment({ commentId: 'cmt-1' });
    const asked = await runtime.askArtboardQuestion({
      boardId: 'brd-1',
      content: '能跳过吗？',
      id: 'art_1',
    });

    expect(reply.content).toContain('cmt-3');
    expect(resolved.content).toContain('Resolved thread cmt-1');
    expect(asked.content).toContain('cmt-4');
    expect(asked.content).toContain('finalize');
    expect(askQuestion).toHaveBeenCalledWith({
      boardId: 'brd-1',
      content: '能跳过吗？',
      id: 'art_1',
    });
  });

  it('passes a refused comment call back as a failure', async () => {
    const resolveComment = vi
      .fn()
      .mockResolvedValue({ code: 'not_found', message: 'No comment cmt-x', ok: false });
    const result = await new ArtboardExecutionRuntime(
      service({ resolveComment }),
    ).resolveArtboardComment({ commentId: 'cmt-x' });

    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ type: 'not_found' });
  });
});

/** A journey of two screens no edge joins: two starting screens. */
const brokenJourney = () => {
  const base = snapshot();
  const [first] = base.content.boards;
  return snapshot({
    content: {
      ...base.content,
      boards: [first, { ...first, id: 'brd-2', title: '已有项目' }],
    },
  });
};

describe('ArtboardExecutionRuntime question replies', () => {
  it('says the question is resolved when the reply follows the user’s answer', async () => {
    const replyComment = vi
      .fn()
      .mockResolvedValue({ commentId: 'cmt-2', ok: true, resolvedThread: true });
    const result = await new ArtboardExecutionRuntime(
      service({ replyComment }),
    ).replyArtboardComment({ commentId: 'cmt-1', content: '已放到标题旁' });
    expect(result.content).toContain('resolved');
    expect(result.state).toEqual({ commentId: 'cmt-2', resolvedThread: true });
  });
});

describe('ArtboardExecutionRuntime check', () => {
  it('lists what keeps the board from being finalized as errors', async () => {
    const read = vi.fn().mockResolvedValue({ artboard: brokenJourney(), files: [], ok: true });
    const result = await new ArtboardExecutionRuntime(service({ read })).checkArtboard({
      id: 'art_1',
    });

    expect(result.success).toBe(true);
    expect(result.content).toContain('check: issues · 1 errors');
    expect(result.content).toContain('brd-1 "空项目", brd-2 "已有项目"');
    expect(result.state).toEqual({
      artboardId: 'art_1',
      errors: 1,
      pending: 0,
      status: 'issues',
      warnings: 0,
    });
  });

  it('reports a clean board as clean', async () => {
    const read = vi.fn().mockResolvedValue({ artboard: snapshot(), files: [], ok: true });
    const result = await new ArtboardExecutionRuntime(service({ read })).checkArtboard({
      id: 'art_1',
    });
    expect(result.content).toBe('check: clean · 0 errors · 0 warnings · 0 waiting on the user');
  });

  it('accepts a write that leaves the journey broken and says what to fix', async () => {
    const update = vi.fn().mockResolvedValue({
      artboard: brokenJourney(),
      changedIds: ['brd-2'],
      changedPaths: [],
      ok: true,
    });
    const result = await new ArtboardExecutionRuntime(service({ update })).updateArtboard({
      id: 'art_1',
      revision: 1,
    });

    expect(result.success).toBe(true);
    expect(result.content).toContain('check: issues · 1 errors');
    expect(result.content).toContain('checkArtboard');
  });

  it('adds nothing to the result of a write that leaves the board clean', async () => {
    const update = vi.fn().mockResolvedValue({
      artboard: snapshot(),
      changedIds: ['brd-1'],
      changedPaths: [],
      ok: true,
    });
    const result = await new ArtboardExecutionRuntime(service({ update })).updateArtboard({
      id: 'art_1',
      revision: 1,
    });
    expect(result.content).not.toContain('check:');
  });
});

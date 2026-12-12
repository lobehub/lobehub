import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerArtboardCommand } from './artboard';
import type * as SnapshotModule from './artboardSnapshot';
import type * as ResourceUrlModule from './resourceUrl';

const {
  confirm,
  create,
  deleteBoard,
  list,
  listFiles,
  output,
  prepareFileUploads,
  publish,
  read,
  readFile,
  snapshot,
  update,
  writeFiles,
} = vi.hoisted(() => ({
  snapshot: vi.fn(),
  confirm: vi.fn(),
  create: vi.fn(),
  deleteBoard: vi.fn(),
  list: vi.fn(),
  listFiles: vi.fn(),
  output: vi.fn(),
  prepareFileUploads: vi.fn(),
  publish: vi.fn(),
  read: vi.fn(),
  readFile: vi.fn(),
  update: vi.fn(),
  writeFiles: vi.fn(),
}));
vi.mock('../api/client', () => ({
  getTrpcClient: async () => ({
    artboard: {
      create: { mutate: create },
      delete: { mutate: deleteBoard },
      list: { query: list },
      listFiles: { query: listFiles },
      prepareFileUploads: { mutate: prepareFileUploads },
      publish: { mutate: publish },
      read: { query: read },
      readFile: { query: readFile },
      update: { mutate: update },
      writeFiles: { mutate: writeFiles },
    },
  }),
}));
vi.mock('../utils/format', () => ({ confirm, outputJson: output }));
vi.mock('../settings', () => ({ resolveServerUrl: () => 'https://app.test' }));
vi.mock('./artboardSnapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof SnapshotModule>()),
  snapshotArtboard: snapshot,
}));
vi.mock('./resourceUrl', async (importOriginal) => ({
  ...(await importOriginal<typeof ResourceUrlModule>()),
  resolveUrlBuilder: async () => (pathname?: string) =>
    pathname ? `https://app.test/acme${pathname}` : undefined,
}));

const board = {
  content: {
    boards: [
      {
        expected: null,
        flowNodeId: null,
        groupId: 'abg_1',
        id: 'brd-1',
        pageId: 'abp_1',
        rect: { h: 400, w: 640, x: 0, y: 0 },
        roundId: null,
        source: { hash: 'abc', kind: 'file', path: 'pages/empty.html' },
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
  id: 'art_8f2k',
  phase: 'discuss',
  revision: 2,
  taskId: 'task_1',
  title: '首次进入',
};

describe('lh artboard', () => {
  let log: ReturnType<typeof vi.spyOn>;
  const originalTopic = process.env.LOBEHUB_TOPIC_ID;

  beforeEach(() => {
    snapshot.mockResolvedValue({ captured: [], failed: [], skipped: 'no-browser' });
    vi.clearAllMocks();
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    process.env.LOBEHUB_TOPIC_ID = 'tpc_run';
  });

  afterEach(() => {
    log.mockRestore();
    if (originalTopic === undefined) delete process.env.LOBEHUB_TOPIC_ID;
    else process.env.LOBEHUB_TOPIC_ID = originalTopic;
  });

  const run = (args: string[]) => {
    const program = new Command();
    registerArtboardCommand(program);
    return program.parseAsync(args, { from: 'user' });
  };

  it('creates a board in the run’s conversation and prints the result line', async () => {
    create.mockResolvedValue({ artboard: board, changedIds: ['abg_1', 'brd-1'] });
    const ops = [{ group: { kind: 'journey', title: '旅程' }, type: 'addGroup' }];
    await run(['artboard', 'create', '--title', '首次进入', '--ops', JSON.stringify(ops)]);

    expect(create).toHaveBeenCalledWith({
      description: undefined,
      files: undefined,
      ops,
      taskId: undefined,
      title: '首次进入',
      topicId: 'tpc_run',
    });
    expect(log).toHaveBeenCalledWith('artboard art_8f2k · revision 2 · 1 groups · 1 boards');
    expect(log).toHaveBeenCalledWith('url: https://app.test/acme/artboards/art_8f2k');
  });

  it('creates a board with neither a conversation nor a task', async () => {
    delete process.env.LOBEHUB_TOPIC_ID;
    create.mockResolvedValue({ artboard: board, changedIds: [] });
    await run(['artboard', 'create', '--title', 'x']);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: undefined, topicId: undefined }),
    );
  });

  it('updates with the revision it read and prints JSON on request', async () => {
    update.mockResolvedValue({ artboard: board, changedIds: ['brd-1'] });
    const ops = [{ id: 'brd-1', patch: { x: 10 }, type: 'updateBoard' }];
    await run([
      'artboard',
      'update',
      'art_8f2k',
      '--revision',
      '1',
      '--ops',
      JSON.stringify(ops),
      '--json',
    ]);

    expect(update).toHaveBeenCalledWith({ files: undefined, id: 'art_8f2k', ops, revision: 1 });
    expect(output).toHaveBeenCalledWith({
      artboard: board,
      changedIds: ['brd-1'],
      id: 'art_8f2k',
      url: 'https://app.test/acme/artboards/art_8f2k',
    });
    // The id and link lead the JSON, so `| head` keeps them.
    expect(Object.keys(output.mock.calls[0][0]).slice(0, 2)).toEqual(['id', 'url']);
    expect(log).not.toHaveBeenCalled();
  });

  it('lists the boards of the run’s project with each board’s page', async () => {
    list.mockResolvedValue([board]);
    await run(['artboard', 'list']);
    expect(list).toHaveBeenCalledWith({ taskId: undefined, topicId: 'tpc_run' });
    expect(log).toHaveBeenCalledWith(
      'art_8f2k  首次进入  discuss  revision 2  https://app.test/acme/artboards/art_8f2k',
    );
  });

  it('publishes a board and prints its public link', async () => {
    publish.mockResolvedValue({ url: 'https://onboarding.lobe.page' });
    await run(['artboard', 'publish', 'art_8f2k']);
    expect(publish).toHaveBeenCalledWith({ id: 'art_8f2k' });
    expect(log).toHaveBeenCalledWith('published https://onboarding.lobe.page');
  });

  it('deletes a board only after confirmation unless --yes is given', async () => {
    confirm.mockResolvedValue(false);
    await run(['artboard', 'delete', 'art_8f2k']);
    expect(deleteBoard).not.toHaveBeenCalled();

    await run(['artboard', 'delete', 'art_8f2k', '--yes']);
    expect(deleteBoard).toHaveBeenCalledWith({ id: 'art_8f2k' });
    expect(log).toHaveBeenCalledWith('deleted art_8f2k');
  });

  it('reads a board and prints its content', async () => {
    read.mockResolvedValue({ artboard: board });
    await run(['artboard', 'read', 'art_8f2k']);

    expect(read).toHaveBeenCalledWith({ id: 'art_8f2k' });
    expect(log).toHaveBeenCalledWith('artboard art_8f2k · revision 2 · 1 groups · 1 boards');
  });

  it('writes files and ops in one update', async () => {
    update.mockResolvedValue({ artboard: board, changedIds: [] });
    const files = { writes: [{ content: '<h1>A</h1>', path: 'pages/a.html' }] };
    await run([
      'artboard',
      'update',
      'art_8f2k',
      '--revision',
      '2',
      '--files',
      JSON.stringify(files),
    ]);

    expect(update).toHaveBeenCalledWith({ files, id: 'art_8f2k', ops: undefined, revision: 2 });
  });

  it('lists the files of a board with their sizes', async () => {
    listFiles.mockResolvedValue([
      { contentType: 'text/html', hash: 'abc', path: 'pages/empty.html', size: 2048 },
    ]);
    await run(['artboard', 'files', 'list', 'art_8f2k']);

    expect(listFiles).toHaveBeenCalledWith({ id: 'art_8f2k' });
    expect(log).toHaveBeenCalledWith('pages/empty.html  2048 B');
  });

  it('lists the files as JSON on request', async () => {
    const files = [{ contentType: 'text/html', hash: 'abc', path: 'pages/empty.html', size: 2048 }];
    listFiles.mockResolvedValue(files);
    await run(['artboard', 'files', 'list', 'art_8f2k', '--json']);

    expect(output).toHaveBeenCalledWith(files);
  });

  it('prints one file as text', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    readFile.mockResolvedValue({
      content: '<h1>空项目</h1>',
      contentType: 'text/html',
      path: 'pages/empty.html',
    });
    await run(['artboard', 'files', 'read', 'art_8f2k', 'pages/empty.html']);

    expect(readFile).toHaveBeenCalledWith({ id: 'art_8f2k', path: 'pages/empty.html' });
    expect(write).toHaveBeenCalledWith('<h1>空项目</h1>');
    write.mockRestore();
  });

  it('refuses to print a binary file', async () => {
    readFile.mockResolvedValue({
      base64: 'iVBORw==',
      contentType: 'image/png',
      path: 'shots/a.png',
    });
    await expect(run(['artboard', 'files', 'read', 'art_8f2k', 'shots/a.png'])).rejects.toThrow(
      'shots/a.png is binary',
    );
  });

  describe('files write', () => {
    let dir: string;
    const fetchMock = vi.fn();

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artboard-files-'));
      writeFiles.mockResolvedValue({ files: [] });
      prepareFileUploads.mockResolvedValue({ uploads: [] });
      fetchMock.mockReset();
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
      fs.rmSync(dir, { force: true, recursive: true });
      vi.unstubAllGlobals();
    });

    it('writes a text file read from stdin as content', async () => {
      const stdin = vi
        .spyOn(process, 'stdin', 'get')
        .mockReturnValue(Readable.from([Buffer.from('<h1>新</h1>')]) as typeof process.stdin);
      await run(['artboard', 'files', 'write', 'art_8f2k', 'pages/new.html']);
      stdin.mockRestore();

      expect(writeFiles).toHaveBeenCalledWith({
        files: { writes: [{ content: '<h1>新</h1>', path: 'pages/new.html' }] },
        id: 'art_8f2k',
      });
    });

    it('writes a binary file from --from as base64', async () => {
      const png = Buffer.from([137, 80, 78, 71]);
      fs.writeFileSync(path.join(dir, 'a.png'), png);
      await run([
        'artboard',
        'files',
        'write',
        'art_8f2k',
        'shots/a.png',
        '--from',
        path.join(dir, 'a.png'),
      ]);

      expect(writeFiles).toHaveBeenCalledWith({
        files: { writes: [{ base64: png.toString('base64'), path: 'shots/a.png' }] },
        id: 'art_8f2k',
      });
    });

    it('sends a large file through a presigned upload', async () => {
      const image = Buffer.alloc(3 * 1024 * 1024, 5);
      fs.writeFileSync(path.join(dir, 'big.png'), image);
      prepareFileUploads.mockResolvedValue({
        uploads: [{ path: 'shots/big.png', url: 'https://s3.test/blob' }],
      });
      await run([
        'artboard',
        'files',
        'write',
        'art_8f2k',
        'shots/big.png',
        '--from',
        path.join(dir, 'big.png'),
      ]);

      expect(prepareFileUploads).toHaveBeenCalledWith({
        files: [{ path: 'shots/big.png', size: image.byteLength }],
        id: 'art_8f2k',
      });
      expect(fetchMock.mock.calls[0][0]).toBe('https://s3.test/blob');
      expect(fetchMock.mock.calls[0][1].method).toBe('PUT');
      expect(writeFiles).toHaveBeenCalledWith({
        files: { writes: [{ path: 'shots/big.png', uploaded: true }] },
        id: 'art_8f2k',
      });
    });

    it('refuses a path a board cannot serve', async () => {
      fs.writeFileSync(path.join(dir, 'notes.md'), '# notes');
      await expect(
        run([
          'artboard',
          'files',
          'write',
          'art_8f2k',
          'notes.md',
          '--from',
          path.join(dir, 'notes.md'),
        ]),
      ).rejects.toThrow('notes.md');
      expect(writeFiles).not.toHaveBeenCalled();
    });
  });

  it('pushes a folder with --prune without reading the boards that point at its files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artboard-push-cmd-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<p>hi</p>');
    listFiles.mockResolvedValue([
      { contentType: 'text/html', hash: 'x', path: 'pages/empty.html', size: 1 },
    ]);
    writeFiles.mockResolvedValue({ files: [] });

    await run(['artboard', 'push', 'art_8f2k', dir, '--prune']);
    fs.rmSync(dir, { force: true, recursive: true });

    expect(read).not.toHaveBeenCalled();
    expect(writeFiles).toHaveBeenLastCalledWith({
      files: { deletes: ['pages/empty.html'] },
      id: 'art_8f2k',
    });
    expect(log.mock.calls).toEqual([['pushed 1 · unchanged 0 · deleted 1']]);
  });

  it('screenshots the pushed pages and the stale boards after a push, unless told not to', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artboard-push-cmd-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<p>hi</p>');
    listFiles.mockResolvedValue([]);
    writeFiles.mockResolvedValue({ files: [] });
    snapshot.mockResolvedValue({
      captured: [
        {
          dynamic: true,
          path: '.snapshots/index.html.390.webp',
          reasons: ['media'],
          source: 'index.html',
          w: 390,
        },
      ],
      failed: [],
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await run(['artboard', 'push', 'art_8f2k', dir]);
    await run(['artboard', 'push', 'art_8f2k', dir, '--no-snapshot']);
    fs.rmSync(dir, { force: true, recursive: true });

    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(snapshot).toHaveBeenCalledWith(expect.anything(), 'art_8f2k', {
      paths: ['index.html'],
      serverUrl: 'https://app.test',
      stale: true,
    });
    expect(error.mock.calls).toEqual([['snapshots 1 (dynamic: index.html)']]);
  });

  it('still refreshes stale screenshots when a push uploads nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artboard-push-cmd-'));
    listFiles.mockResolvedValue([{ contentType: 'text/css', hash: 'x', path: 'app.css', size: 1 }]);
    writeFiles.mockResolvedValue({ files: [] });

    await run(['artboard', 'push', 'art_8f2k', dir, '--prune']);
    fs.rmSync(dir, { force: true, recursive: true });

    expect(snapshot).toHaveBeenCalledWith(expect.anything(), 'art_8f2k', {
      paths: [],
      serverUrl: 'https://app.test',
      stale: true,
    });
  });

  it('removes files', async () => {
    writeFiles.mockResolvedValue({ files: [] });
    await run(['artboard', 'files', 'rm', 'art_8f2k', 'pages/a.html', 'shots/b.png']);

    expect(writeFiles).toHaveBeenCalledWith({
      files: { deletes: ['pages/a.html', 'shots/b.png'] },
      id: 'art_8f2k',
    });
  });
});

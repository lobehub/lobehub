import { type ArtboardBoardView, artboardSnapshotPath } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type ArtboardSnapshotApi,
  describeSnapshotResult,
  selectSnapshotTargets,
  snapshotArtboard,
  type SnapshotBrowser,
} from './artboardSnapshot';

const board = (
  id: string,
  path: string | null,
  w: number,
  extra: Partial<ArtboardBoardView> = {},
): ArtboardBoardView => ({
  expected: null,
  flowNodeId: null,
  groupId: null,
  id,
  pageId: 'page_1',
  rect: { h: 844, w, x: 0, y: 0 },
  roundId: null,
  snapshot: null,
  source: path ? { hash: 'h', kind: 'file', path } : null,
  title: id,
  type: path ? 'html' : 'decision',
  ...extra,
});

const fresh = { h: 844, path: '.snapshots/x.webp', stale: false, w: 390 };

describe('selectSnapshotTargets', () => {
  const boards = [
    board('a', 'pages/a.html', 390),
    board('a-wide', 'pages/a.html', 1280.4),
    board('a-again', 'pages/a.html', 390),
    board('a-short', 'pages/a.html', 390, { rect: { h: 700, w: 390, x: 0, y: 0 } }),
    board('b', 'pages/b.html', 390, { snapshot: fresh }),
    board('c', 'pages/c.html', 390, { snapshot: { ...fresh, stale: true } }),
    board('img', 'shots/x.png', 390, { type: 'image' }),
    board('decide', null, 390),
    board('unwritten', 'pages/d.html', 390, {
      source: { hash: null, kind: 'file', path: 'pages/d.html' },
    }),
  ];

  it('captures written pages at every board width, and the phone viewport when no board shows one', () => {
    expect(
      selectSnapshotTargets(boards, { paths: ['pages/a.html', 'pages/new.html', 'a.css'] }),
    ).toEqual([
      { h: 844, source: 'pages/a.html', w: 390 },
      { h: 844, source: 'pages/a.html', w: 1280 },
      { h: 700, source: 'pages/a.html', w: 390 },
      { h: 844, source: 'pages/new.html', w: 390 },
    ]);
  });

  it('captures boards whose snapshot is missing or stale, skipping images, decisions and unwritten pages', () => {
    expect(
      selectSnapshotTargets(boards, { stale: true }).map((t) => `${t.source}@${t.w}x${t.h}`),
    ).toEqual([
      'pages/a.html@390x844',
      'pages/a.html@1280x844',
      'pages/a.html@390x700',
      'pages/c.html@390x844',
    ]);
  });
});

const api = (boards: ArtboardBoardView[], fileBaseUrl: string | null = '/artboard-files/tok/') => {
  const recordSnapshots = vi.fn(async () => ({}));
  const writeFiles = vi.fn(async () => ({}));
  const value: ArtboardSnapshotApi = {
    get: { query: vi.fn(async () => ({ artboard: { content: { boards } }, fileBaseUrl })) },
    listFiles: {
      query: vi.fn(async () => [
        { hash: 'p1', path: 'pages/a b.html', size: 1 },
        { hash: 's1', path: '.snapshots/old.webp', size: 1 },
      ]),
    },
    prepareFileUploads: { mutate: vi.fn(async () => ({ uploads: [] })) },
    recordSnapshots: { mutate: recordSnapshots },
    writeFiles: { mutate: writeFiles },
  };
  return { api: value, recordSnapshots, writeFiles };
};

const fakeBrowser = (fail?: string) => {
  const urls: string[] = [];
  const close = vi.fn(async () => {});
  const browser: SnapshotBrowser = {
    capture: async (url, viewport) => {
      urls.push(url);
      if (fail && url.includes(fail)) throw new Error('net::ERR_FAILED');
      return {
        bytes: Buffer.from([82, 73, 70, 70]),
        dynamic: url.includes('motion'),
        h: viewport.h + 100,
        reasons: url.includes('motion') ? ['animation'] : [],
      };
    },
    close,
  };
  return { browser, close, urls };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('snapshotArtboard', () => {
  it('loads each page from the file route, uploads the screenshots and records them', async () => {
    const {
      api: client,
      recordSnapshots,
      writeFiles,
    } = api([board('a', 'pages/a b.html', 390), board('m', 'motion.html', 390)]);
    const { browser, close, urls } = fakeBrowser();

    const result = await snapshotArtboard(client, 'art_1', {
      browser: async () => browser,
      serverUrl: 'https://app.lobehub.com',
      stale: true,
    });

    expect(urls).toEqual([
      'https://app.lobehub.com/artboard-files/tok/pages/a%20b.html',
      'https://app.lobehub.com/artboard-files/tok/motion.html',
    ]);
    expect(writeFiles.mock.calls[0][0]).toEqual({
      files: {
        writes: [
          { base64: 'UklGRg==', path: artboardSnapshotPath('pages/a b.html', 390, 844) },
          { base64: 'UklGRg==', path: artboardSnapshotPath('motion.html', 390, 844) },
        ],
      },
      id: 'art_1',
    });
    expect(recordSnapshots).toHaveBeenCalledWith({
      id: 'art_1',
      versions: { 'pages/a b.html': 'p1' },
      snapshots: [
        {
          dynamic: false,
          h: 944,
          path: artboardSnapshotPath('pages/a b.html', 390, 844),
          source: 'pages/a b.html',
          vh: 844,
          w: 390,
        },
        {
          dynamic: true,
          h: 944,
          path: artboardSnapshotPath('motion.html', 390, 844),
          source: 'motion.html',
          vh: 844,
          w: 390,
        },
      ],
    });
    expect(result.failed).toEqual([]);
    expect(describeSnapshotResult(result)).toEqual(['snapshots 2 (dynamic: motion.html)']);
    expect(close).toHaveBeenCalled();
  });

  it('skips quietly without a browser, without a file route, or when turned off', async () => {
    const boards = [board('a', 'a.html', 390)];

    const noBrowser = api(boards);
    expect(
      await snapshotArtboard(noBrowser.api, 'art_1', {
        browser: async () => undefined,
        serverUrl: 'https://x',
        stale: true,
      }),
    ).toEqual({ captured: [], failed: [], skipped: 'no-browser' });
    expect(noBrowser.writeFiles).not.toHaveBeenCalled();

    const noRoute = api(boards, null);
    const browser = vi.fn();
    expect(
      (
        await snapshotArtboard(noRoute.api, 'art_1', {
          browser,
          serverUrl: 'https://x',
          stale: true,
        })
      ).skipped,
    ).toBe('no-file-url');
    expect(browser).not.toHaveBeenCalled();

    vi.stubEnv('LOBEHUB_ARTBOARD_SNAPSHOT', '0');
    expect(
      (
        await snapshotArtboard(api(boards).api, 'art_1', {
          browser,
          serverUrl: 'https://x',
          stale: true,
        })
      ).skipped,
    ).toBe('disabled');
  });

  it('does not start a browser when only non-HTML files were written', async () => {
    const browser = vi.fn();
    const { api: client } = api([board('a', 'a.html', 390, { snapshot: fresh })]);

    const result = await snapshotArtboard(client, 'art_1', {
      browser,
      paths: ['a.css'],
      serverUrl: 'https://x',
    });

    expect(result.skipped).toBe('nothing-to-capture');
    expect(browser).not.toHaveBeenCalled();
  });

  it('reports a page that fails to render and still records the others', async () => {
    const { api: client, recordSnapshots } = api([
      board('a', 'a.html', 390),
      board('b', 'broken.html', 390),
    ]);
    const { browser } = fakeBrowser('broken');

    const result = await snapshotArtboard(client, 'art_1', {
      browser: async () => browser,
      serverUrl: 'https://x',
      stale: true,
    });

    expect(result.captured.map((shot) => shot.source)).toEqual(['a.html']);
    expect(result.failed).toEqual([{ error: 'net::ERR_FAILED', source: 'broken.html', w: 390 }]);
    expect(recordSnapshots.mock.calls[0][0].snapshots).toHaveLength(1);
  });

  it('never throws when the server refuses', async () => {
    const { api: client } = api([board('a', 'a.html', 390)]);
    client.recordSnapshots.mutate = vi.fn(async () => {
      throw new Error('FORBIDDEN');
    });
    const { browser, close } = fakeBrowser();

    const result = await snapshotArtboard(client, 'art_1', {
      browser: async () => browser,
      serverUrl: 'https://x',
      stale: true,
    });

    expect(result.failed).toEqual([{ error: 'FORBIDDEN', source: '*', w: 0 }]);
    expect(close).toHaveBeenCalled();
  });
});

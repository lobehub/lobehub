// @vitest-environment node
import { createHash } from 'node:crypto';

import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { projects, tasks, topics, users } from '@/database/schemas';

import { ArtboardServiceError } from '../errors';
import type { ArtboardBlobStore } from '../files';
import { ArtboardService } from '../index';
import type { ArtboardSourceResolver } from '../sources';

const userId = 'artboard-snapshot-user';
const projectId = 'prj_artboard_snapshot';
const topicId = 'tpc_artboard_snapshot';
const context = { topicId };

const db: LobeChatDatabase = await getTestDB();

const sources: ArtboardSourceResolver = {
  imageBytes: async () => undefined,
  importPage: async () => undefined,
};

// The object store's ETag: MD5 of the bytes for a single-part upload.
const etag = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex');

const blobs = new Map<string, Uint8Array>();
const fileStore: ArtboardBlobStore = {
  delete: async (keys) => {
    for (const key of keys) blobs.delete(key);
  },
  list: async (prefix) =>
    [...blobs]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, bytes]) => ({ etag: etag(bytes), key, size: bytes.byteLength })),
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

const service = () =>
  new ArtboardService(db, userId, undefined, { context: { agentId: null }, fileStore, sources });

const errorOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ArtboardServiceError) return error;
    throw error;
  }
  throw new Error('expected an ArtboardServiceError');
};

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(projects).values({ id: projectId, name: 'Snapshots', userId });
  await db.insert(topics).values({ id: topicId, projectId, title: '截图', userId });
  blobs.clear();
});

afterEach(async () => {
  await db.delete(tasks).where(eq(tasks.createdByUserId, userId));
  await db.delete(users).where(eq(users.id, userId));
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

  const homeRecord = {
    dynamic: false,
    h: 844,
    path: '.snapshots/pages/home.html.390x844.webp',
    source: 'pages/home.html',
    vh: 844,
    w: 390,
  };

  it('follows @import chains, so an image a nested stylesheet loads also stales it', async () => {
    const id = await createStyled();
    await service().writeFiles(id, {
      writes: [
        { content: '@import "theme.css";', path: 'styles/app.css' },
        {
          content: '@import "app.css"; body{background:url(../images/deep.png)}',
          path: 'styles/theme.css',
        },
      ],
    });
    await service().recordSnapshots(id, [homeRecord]);
    expect((await boardOf(id)).snapshot?.stale).toBe(false);

    await service().writeFiles(id, {
      writes: [{ base64: Buffer.from(webp).toString('base64'), path: 'images/deep.png' }],
    });

    expect((await boardOf(id)).snapshot?.stale).toBe(true);
  });

  it('fingerprints the versions read before capture, so a file written meanwhile shows stale', async () => {
    const id = await createStyled();
    const before = Object.fromEntries(
      (await service().listFiles(id)).map((file) => [file.path, file.hash]),
    );
    // Written after the browser loaded the page, before the record arrives.
    await service().writeFiles(id, {
      writes: [{ content: 'body{color:red}', path: 'styles/app.css' }],
    });

    await service().recordSnapshots(id, [homeRecord], before);
    expect((await boardOf(id)).snapshot?.stale).toBe(true);

    await service().recordSnapshots(
      id,
      [homeRecord],
      Object.fromEntries((await service().listFiles(id)).map((file) => [file.path, file.hash])),
    );
    expect((await boardOf(id)).snapshot?.stale).toBe(false);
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

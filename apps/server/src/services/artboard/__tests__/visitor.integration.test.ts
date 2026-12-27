// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import { getTestDB } from '@lobechat/database/test-utils';
import type { AgentShareVisitorContext } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ArtboardModel } from '@/database/models/artboard';
import { WorkModel } from '@/database/models/work';
import {
  artboards,
  files,
  generationBatches,
  generations,
  generationTopics,
  messagePlugins,
  messages,
  projects,
  tasks,
  topics,
  users,
} from '@/database/schemas';
import { resolveRunWorkAccessScope } from '@/server/services/workRegistration/shareWorkScope';

import type * as FilesModule from '../files';
import { createArtboardToolService } from '../toolService';

const stored = vi.hoisted(() => new Map<string, Uint8Array>());

vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileByteArray = async () => new Uint8Array([137, 80, 78, 71]);
  },
}));
vi.mock('../files', async (importOriginal) => {
  const actual = await importOriginal<typeof FilesModule>();
  return {
    ...actual,
    createFileServiceArtboardBlobStore: () => ({
      delete: async (keys: string[]) => keys.forEach((key) => stored.delete(key)),
      list: async (prefix: string) =>
        [...stored]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({ etag: `${bytes.byteLength}`, key, size: bytes.byteLength })),
      presignWrite: async (key: string) => ({ url: `memory://${key}` }),
      read: async (key: string) => stored.get(key)!,
      write: async (key: string, bytes: Uint8Array) => void stored.set(key, bytes),
    }),
  };
});

const db: LobeChatDatabase = await getTestDB();

const userId = 'artboard-visitor-owner';
const [firstTopic, laterTopic, otherTopic] = ['tpc_av_first', 'tpc_av_later', 'tpc_av_other'];
const visitor = { shareId: 'share_1', visitorUserId: 'visitor_a' };

const tool = (topicId: string | undefined = firstTopic, overrides: object = {}) =>
  createArtboardToolService(db, {
    taskId: 'task_av',
    topicId,
    userId,
    visitor: { ...visitor, ...overrides } as AgentShareVisitorContext,
  });
const ownerTool = () => createArtboardToolService(db, { topicId: 'tpc_av_owner', userId });

const cleanup = () => db.delete(users).where(eq(users.id, userId));

const seedImage = (id: string, metadata: Record<string, unknown> | null = null) =>
  db.insert(files).values({
    fileType: 'image/png',
    id,
    metadata,
    name: `${id}.png`,
    size: 4,
    url: `k/${id}.png`,
    userId,
  });

// Not through `create`: it resolves images inside its transaction, and PGlite has one connection.
const copyIn = async (fileRef: string, topicId = firstTopic) => {
  const created = await tool(topicId).create({ title: '看图' });
  if (!created.ok) throw new Error(created.message);
  return tool(topicId).writeFiles({
    id: created.artboard.id,
    writes: [{ fileRef, path: 'img/a.png' }],
  });
};

beforeEach(async () => {
  await cleanup();
  stored.clear();
  await db.insert(users).values({ id: userId });
  await db.insert(projects).values({ id: 'prj_av', name: 'Private project', userId });
  await db.insert(topics).values(
    [firstTopic, laterTopic, otherTopic, 'tpc_av_owner'].map((id) => ({
      id,
      projectId: 'prj_av',
      userId,
    })),
  );
  await db.insert(tasks).values({
    createdByUserId: userId,
    id: 'task_av',
    identifier: 'T-1',
    instruction: 'x',
    projectId: 'prj_av',
    seq: 1,
  });
});

afterEach(cleanup);

describe('the artboard tool in a visitor run of a shared Agent', () => {
  it("makes a board of the visitor's own, outside the owner's project and tasks", async () => {
    const created = await tool().create({ title: '首页方案' });
    if (!created.ok) throw new Error(created.message);

    const [row] = await db.select().from(artboards).where(eq(artboards.id, created.artboard.id));
    expect(row).toMatchObject({
      metadata: { agentShare: visitor },
      projectId: null,
      taskId: null,
      topicId: firstTopic,
    });
    expect(created.task).toBeNull();
  });

  it('refuses to link a task of the owner', async () => {
    expect(await tool().create({ taskId: 'task_av', title: '首页方案' })).toMatchObject({
      code: 'invalid',
      ok: false,
    });
  });

  it('never reaches a board of the owner or of another visitor', async () => {
    const own = await ownerTool().create({ title: '内部画板' });
    const theirs = await tool(otherTopic, { visitorUserId: 'visitor_b' }).create({ title: 'B' });
    if (!own.ok || !theirs.ok) throw new Error('setup failed');

    for (const { id } of [own.artboard, theirs.artboard]) {
      for (const result of [
        await tool().read({ id }),
        await tool().readFile({ id, path: 'a.html' }),
        await tool().update({ id, ops: [], revision: 1 }),
        await tool().writeFiles({ id, writes: [{ content: 'x', path: 'a.html' }] }),
        await tool().listComments({ id }),
      ])
        expect(result).toMatchObject({ code: 'not_found', ok: false });
    }
    expect(await tool().list()).toEqual({ artboards: [], ok: true });
  });

  it('finds the board again when the visitor comes back in a new topic', async () => {
    const created = await tool().create({ title: '首页方案' });
    if (!created.ok) throw new Error(created.message);
    const { id } = created.artboard;

    expect(await tool(laterTopic).list()).toMatchObject({ artboards: [{ id }] });
    expect(
      await tool(laterTopic).writeFiles({ id, writes: [{ content: 'hi', path: 'a.html' }] }),
    ).toMatchObject({ ok: true, paths: ['a.html'] });
    expect(await tool().readFile({ id, path: 'a.html' })).toMatchObject({ content: 'hi' });

    // Each topic shows its own card of the same board.
    for (const topicId of [firstTopic, laterTopic]) {
      const work = await new WorkModel(
        db,
        userId,
        undefined,
        resolveRunWorkAccessScope({ shareVisitor: visitor, topicId })!,
      ).registerArtboard({
        artboardId: id,
        changeType: 'updated',
        title: '首页方案',
        toolIdentifier: 'lobe-artboard',
        toolName: 'updateArtboard',
        topicId,
      });
      expect(work).toMatchObject({ metadata: { agentShare: { topicId } }, resourceId: id });
    }
    expect(await new ArtboardModel(db, userId).listRecent()).toEqual([]);
  });

  it('brings in only images of the visitor or of this conversation', async () => {
    await seedImage('file_owner');
    await seedImage('file_upload', { agentShare: visitor });
    await seedImage('file_theirs', { agentShare: { ...visitor, visitorUserId: 'visitor_b' } });

    expect(await copyIn('file_upload')).toMatchObject({ ok: true });
    for (const fileRef of ['file_owner', 'file_theirs'])
      expect(await copyIn(fileRef)).toMatchObject({ ok: false });
  });

  it('brings in an image this conversation generated, not one from elsewhere', async () => {
    await seedImage('file_generated');
    await db.insert(generationTopics).values({ id: 'gt_av', userId });
    await db.insert(generationBatches).values({
      generationTopicId: 'gt_av',
      id: 'gb_av',
      model: 'm',
      prompt: 'p',
      provider: 'p',
      userId,
    });
    const [{ id: generationId }] = await db
      .insert(generations)
      .values({ fileId: 'file_generated', generationBatchId: 'gb_av', userId })
      .returning();
    await db
      .insert(messages)
      .values({ content: '', id: 'msg_av', role: 'tool', topicId: firstTopic, userId });
    await db.insert(messagePlugins).values({
      apiName: 'generateImage',
      id: 'msg_av',
      identifier: 'lobe-image-generation',
      state: { generations: [{ generationId }] },
      userId,
    });

    expect(await copyIn('file_generated')).toMatchObject({ ok: true });
    expect(await copyIn('file_generated', otherTopic)).toMatchObject({ ok: false });
  });

  it('does not run without a topic, or when the visitor pays for the run', () => {
    const build = (topicId: string | undefined, visitorScope?: object) => () =>
      createArtboardToolService(db, {
        topicId,
        userId,
        visitor: { ...visitor, visitorScope } as AgentShareVisitorContext,
      });
    expect(build(undefined)).toThrow('not available');
    expect(build(firstTopic, { provider: 'x' })).toThrow('not available');
  });
});

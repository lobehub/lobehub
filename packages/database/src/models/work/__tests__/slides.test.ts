// @vitest-environment node
import type { SlidesProposal } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { topics, users, works, workspaces, workVersions } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { WorkModel } from '..';
import { SlidesProposalLimitError, SlidesVersionConflictError } from '../slides';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'work-slides-user';
const otherUserId = 'work-slides-other';
const topicId = 'work-slides-topic';
const workspaceId = 'work-slides-ws';

const file = (fileId: string) => ({
  fileId,
  mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  name: 'Q4.pptx',
  size: 1024,
  url: `/f/${fileId}`,
});

const proposal = (id: string): SlidesProposal => ({
  changes: [{ after: '31%', before: '23%', kind: 'text', slide: 1 }],
  createdAt: '2026-12-23T00:00:00.000Z',
  edits: [{ find: '23%', op: 'replaceText', replace: '31%', shape: 's256/2' }],
  id,
  status: 'pending',
  summary: 'Update the growth figure',
});

const model = (user = userId, workspace?: string) => new WorkModel(serverDB, user, workspace);

const versionsOf = (workId: string) =>
  serverDB.select().from(workVersions).where(eq(workVersions.workId, workId));

beforeEach(async () => {
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(topics).values({ id: topicId, userId });
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'ws', primaryOwnerId: userId, slug: workspaceId });
});

afterEach(async () => {
  await serverDB.delete(works);
  await serverDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await serverDB.delete(users);
});

const open = (id = 'file_v1') => model().ensureSlides({ file: file(id) });

describe('slides Works', () => {
  it('keeps the upload as version 1 and is found by any file of the deck', async () => {
    const { work } = await open();
    await open();
    await model().saveSlidesFile({
      expectedFileId: 'file_v1',
      file: file('file_v2'),
      toolName: 'saveSlides',
      workId: work.id,
    });

    const byOld = await model().findSlidesByFileId('file_v1');
    expect(byOld?.work.id).toBe(work.id);
    expect(byOld?.version).toMatchObject({ metadata: { fileId: 'file_v2' }, version: 2 });
    expect(await versionsOf(work.id)).toHaveLength(2);
    expect(await model(otherUserId).findSlidesByFileId('file_v1')).toBeNull();
  });

  it('refuses a save that started from an older file', async () => {
    const { work } = await open();
    const save = (fileId: string) =>
      model().saveSlidesFile({
        expectedFileId: 'file_v1',
        file: file(fileId),
        toolName: 'saveSlides',
        workId: work.id,
      });
    await save('file_a');

    await expect(save('file_b')).rejects.toBeInstanceOf(SlidesVersionConflictError);
    // The same save sent twice is answered, not refused.
    expect((await save('file_a')).version.version).toBe(2);
  });

  it('lets only one of two concurrent saves win', async () => {
    const { work } = await open();
    const results = await Promise.allSettled(
      ['file_a', 'file_b'].map((id) =>
        model().saveSlidesFile({
          expectedFileId: 'file_v1',
          file: file(id),
          toolName: 'saveSlides',
          workId: work.id,
        }),
      ),
    );

    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await versionsOf(work.id)).toHaveLength(2);
  });

  it('shares one version between the saves of an editing session', async () => {
    const { work } = await open();
    const save = (expectedFileId: string, fileId: string, sessionId: string) =>
      model().saveSlidesFile({
        expectedFileId,
        file: file(fileId),
        sessionId,
        toolName: 'saveSlides',
        workId: work.id,
      });

    expect((await save('file_v1', 'file_a', 's1')).replacedFileId).toBeUndefined();
    expect(await save('file_a', 'file_b', 's1')).toMatchObject({
      replacedFileId: 'file_a',
      version: { metadata: { fileId: 'file_b' }, version: 2 },
    });
    expect((await save('file_b', 'file_c', 's2')).version.version).toBe(3);
    // Back in the first session: the other session's version is not touched.
    expect((await save('file_c', 'file_d', 's1')).version.version).toBe(4);
    expect((await model().findSlidesByFileId('file_a'))?.version.metadata?.fileId).toBe('file_d');
  });

  it('settles accepted and rejected proposals with the save and keeps the rest', async () => {
    const { work } = await open();
    for (const id of ['p1', 'p2', 'p3']) await model().putSlidesProposal(work.id, proposal(id));
    await model().putSlidesProposal(work.id, proposal('p1'));

    await model().saveSlidesFile({
      decision: { accepted: ['p1'], rejected: ['p2'] },
      expectedFileId: 'file_v1',
      file: file('file_v2'),
      toolName: 'saveSlides',
      workId: work.id,
    });

    const saved = await model().findSlidesByFileId('file_v2');
    expect(saved?.work.metadata?.slides?.proposals).toMatchObject([
      { edits: [], id: 'p1', status: 'accepted' },
      { edits: [], id: 'p2', status: 'rejected' },
      { edits: proposal('p3').edits, id: 'p3', status: 'pending' },
    ]);
  });

  it('limits undecided proposals', async () => {
    const { work } = await open();
    for (let index = 0; index < 20; index += 1) {
      await model().putSlidesProposal(work.id, proposal(`p${index}`));
    }
    await expect(model().putSlidesProposal(work.id, proposal('more'))).rejects.toBeInstanceOf(
      SlidesProposalLimitError,
    );

    await model().decideSlidesProposals(work.id, { rejected: ['p0'] });
    await expect(model().putSlidesProposal(work.id, proposal('more'))).resolves.toBeUndefined();
  });

  it('lets a workspace member read a shared deck but not change it', async () => {
    const { work } = await model(userId, workspaceId).ensureSlides({
      file: file('file_ws'),
      visibility: 'public',
    });
    const member = model(otherUserId, workspaceId);

    expect((await member.findSlidesByFileId('file_ws'))?.work.id).toBe(work.id);
    await expect(member.putSlidesProposal(work.id, proposal('p1'))).rejects.toThrow('not found');
    await expect(
      member.saveSlidesFile({
        expectedFileId: 'file_ws',
        file: file('file_x'),
        toolName: 'saveSlides',
        workId: work.id,
      }),
    ).rejects.toThrow('not found');
  });

  it('lists the decks of this conversation first', async () => {
    await open('file_other');
    await model().registerFile({
      filePath: '/workspace/plan.pptx',
      metadata: { fileId: 'file_topic', filePath: '/workspace/plan.pptx' },
      title: 'plan.pptx',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'exportFile',
      topicId,
      userId,
    });
    await model().registerFile({
      filePath: '/workspace/data.xlsx',
      metadata: { fileId: 'file_xlsx', filePath: '/workspace/data.xlsx' },
      title: 'data.xlsx',
      toolIdentifier: 'lobe-cloud-sandbox',
      toolName: 'exportFile',
      topicId,
      userId,
    });

    const decks = await model().listSlides({ topicId });
    expect(decks.map(({ version }) => version.metadata?.fileId)).toEqual([
      'file_topic',
      'file_other',
    ]);
  });
});

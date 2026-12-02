// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { channels, files, projects, users, workspaceMembers } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ChannelRepository } from '..';
import { readableChannelAttachments } from '../attachmentRefresh';
import { createChannelFixture } from './testUtils';

const db: LobeChatDatabase = await getTestDB();
const fixture = createChannelFixture(db, 'channel-attachment-refresh');
const outsiderId = 'channel-attachment-refresh-outsider';

beforeEach(async () => {
  await fixture.setup();
  await db.insert(users).values({ id: outsiderId });
});
afterEach(async () => {
  await db.delete(projects).where(eq(projects.workspaceId, fixture.workspaceId));
  await db.delete(users).where(eq(users.id, outsiderId));
  await fixture.cleanup();
});

const createFile = async (name: string) => {
  const [file] = await db
    .insert(files)
    .values({
      fileType: 'image/png',
      name,
      size: 1,
      url: `files/${name}`,
      userId: fixture.memberId,
      workspaceId: fixture.workspaceId,
    })
    .returning();
  return file.id;
};

const refreshAs = async (userId: string, channelId: string, fileIds: string[]) =>
  readableChannelAttachments(db, {
    access: await new ChannelRepository(db, userId, fixture.workspaceId).findAccess(channelId),
    channelId,
    fileIds,
    userId,
    workspaceId: fixture.workspaceId,
  });

describe('re-reading Channel attachments to sign fresh URLs', () => {
  it("returns a member only the requested files the Channel's messages carry", async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const [shot, unsent] = [await createFile('shot.png'), await createFile('unsent.png')];
    await asMember.send(channel.id, {
      content: '',
      fileIds: [shot],
      requestKey: 'req-1',
      routing: 'decision',
    });
    const { channel: other } = await fixture.createTeamChannel('Other');
    const elsewhere = await createFile('elsewhere.png');
    await asMember.send(other.id, {
      content: '',
      fileIds: [elsewhere],
      requestKey: 'req-2',
      routing: 'decision',
    });

    const attachments = await refreshAs(fixture.ownerId, channel.id, [shot, unsent, elsewhere]);

    expect(attachments).toEqual([
      expect.objectContaining({ id: shot, name: 'shot.png', url: 'files/shot.png' }),
    ]);
  });

  it('refuses someone who cannot read the Channel, and a deleted Channel', async () => {
    const { asMember, channel } = await fixture.createTeamChannel();
    const shot = await createFile('shot.png');
    await asMember.send(channel.id, {
      content: '',
      fileIds: [shot],
      requestKey: 'req-1',
      routing: 'decision',
    });

    await expect(refreshAs(outsiderId, channel.id, [shot])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    await db.update(channels).set({ isDeleted: true }).where(eq(channels.id, channel.id));
    await expect(refreshAs(fixture.memberId, channel.id, [shot])).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('lets a teammate who reads an open project Channel without joining re-sign its pictures', async () => {
    await db.insert(workspaceMembers).values([
      { role: 'owner', userId: fixture.ownerId, workspaceId: fixture.workspaceId },
      { userId: fixture.memberId, workspaceId: fixture.workspaceId },
    ]);
    const [project] = await db
      .insert(projects)
      .values({ name: 'Apollo', userId: fixture.ownerId, workspaceId: fixture.workspaceId })
      .returning();
    const owner = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await owner.create({ projectId: project.id, title: 'General' });
    const shot = await createFile('shot.png');
    await owner.send(channel.id, {
      content: '',
      fileIds: [shot],
      requestKey: 'req-1',
      routing: 'fallback',
    });

    expect(await refreshAs(fixture.memberId, channel.id, [shot])).toEqual([
      expect.objectContaining({ id: shot }),
    ]);
  });
});

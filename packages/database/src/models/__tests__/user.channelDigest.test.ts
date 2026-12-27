// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { channelMessages, channels, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { UserModel } from '../user';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'channel-digest-owner';
const readerId = 'channel-digest-reader';
const workspaceId = 'channel-digest-ws';

const cleanup = async () => {
  await serverDB.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await serverDB.delete(users).where(eq(users.id, ownerId));
  await serverDB.delete(users).where(eq(users.id, readerId));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: ownerId }, { id: readerId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'WS', primaryOwnerId: ownerId, slug: workspaceId });
});
afterEach(cleanup);

describe('UserModel.deleteUser', () => {
  it('deletes the digests written for the user, and keeps what they said in the group', async () => {
    const [channel] = await serverDB
      .insert(channels)
      .values({ title: 'Team', userId: ownerId, workspaceId })
      .returning();
    const message = { channelId: channel.id, routingStatus: 'skipped' as const, userId: readerId };
    await serverDB.insert(channelMessages).values([
      { ...message, content: 'Said', requestKey: 'said', sequence: 1 },
      { ...message, content: 'Missed', kind: 'digest', requestKey: 'digest', sequence: 2 },
    ]);

    await UserModel.deleteUser(serverDB, readerId);

    const left = await serverDB
      .select({ content: channelMessages.content, userId: channelMessages.userId })
      .from(channelMessages)
      .where(eq(channelMessages.channelId, channel.id));
    expect(left).toEqual([{ content: 'Said', userId: null }]);
  });
});

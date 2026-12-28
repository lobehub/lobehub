// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { ArtboardCommentModel } from '../comment';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'artboard-comment-fallback-user';
const namelessUserId = 'artboard-comment-fallback-nameless';
const agentId = 'artboard-comment-fallback-agent';

const comments = new ArtboardCommentModel(serverDB, userId);

const cleanup = async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, namelessUserId]));
};

beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values([{ id: userId }, { avatar: null, id: namelessUserId }]);
  await serverDB.insert(agents).values({ avatar: '🤖', id: agentId, userId });
});

afterEach(cleanup);

describe('ArtboardCommentModel.authorsOf · nameless authors', () => {
  it('names an agent and a person that have no display name as null', async () => {
    const authors = await comments.authorsOf([
      { authorAgentId: agentId, authorUserId: userId },
      { authorAgentId: null, authorUserId: namelessUserId },
    ]);

    expect(Object.fromEntries(authors)).toEqual({
      [agentId]: { avatar: '🤖', name: null },
      [namelessUserId]: { avatar: null, name: null },
    });
  });
});

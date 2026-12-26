// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, topics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const ownerId = 'run-visibility-owner';
const askerId = 'run-visibility-asker';
const workspaceId = 'run-visibility-ws';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: ownerId }, { id: askerId }]);
  await serverDB
    .insert(workspaces)
    .values({ id: workspaceId, name: 'ws', primaryOwnerId: ownerId, slug: workspaceId });
  await serverDB.insert(agents).values([
    { id: 'rv-private', userId: ownerId, visibility: 'private', workspaceId },
    { id: 'rv-public', userId: ownerId, visibility: 'public', workspaceId },
  ]);
  await serverDB.insert(topics).values([
    { id: 'rv-own', userId: ownerId, workspaceId },
    { id: 'rv-self', senderId: ownerId, userId: ownerId, workspaceId },
    { id: 'rv-asked', senderId: askerId, userId: ownerId, workspaceId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('AgentModel.getRunAgentAccess', () => {
  const access = (agentId: string, topicId?: string) =>
    new AgentModel(serverDB, ownerId, workspaceId).getRunAgentAccess(agentId, topicId);

  it('reads a private agent as public only while it answers someone else', async () => {
    expect(await access('rv-private', 'rv-asked')).toEqual({
      answersSomeoneElse: true,
      visibility: 'public',
    });
    for (const topicId of ['rv-own', 'rv-self', 'missing', undefined])
      expect(await access('rv-private', topicId)).toEqual({
        answersSomeoneElse: false,
        visibility: 'private',
      });
  });

  it('recognises the asker when the run lost its workspace', async () => {
    const personal = new AgentModel(serverDB, ownerId);
    expect(await personal.getRunAgentAccess('rv-private', 'rv-asked')).toEqual({
      answersSomeoneElse: true,
      visibility: 'public',
    });
  });

  it('leaves public agents and personal spaces as they are', async () => {
    expect(await access('rv-public', 'rv-own')).toMatchObject({ visibility: 'public' });
    await serverDB.insert(topics).values({ id: 'rv-personal', senderId: askerId, userId: ownerId });
    expect(
      await new AgentModel(serverDB, ownerId).getRunAgentAccess('missing', 'rv-personal'),
    ).toEqual({ answersSomeoneElse: false, visibility: null });
  });
});

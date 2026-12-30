import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, chatGroups, sessions, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const userId = 'topic-query-trigger-user';
const agentId = 'topic-query-trigger-agent';
const groupId = 'topic-query-trigger-group';
const sessionId = 'topic-query-trigger-session';
const serverDB: LobeChatDatabase = await getTestDB();
const topicModel = new TopicModel(serverDB, userId);

describe('TopicModel.query trigger', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values({ id: userId });
    await serverDB.insert(agents).values({ id: agentId, userId });
    await serverDB.insert(chatGroups).values({ id: groupId, title: 'Group', userId });
    await serverDB.insert(sessions).values({ id: sessionId, userId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  // Regression: the agent sidebar marks webhook-started topics with a webhook
  // icon by reading `trigger`. The sidebar never asks for `withDetails`, so the
  // lean projection of every branch must carry the column on its own.
  it('projects trigger without withDetails on the agent, group and container branches', async () => {
    await serverDB.insert(topics).values([
      { agentId, id: 't-agent', trigger: 'webhook', userId },
      { groupId, id: 't-group', trigger: 'webhook', userId },
      { id: 't-container', sessionId, trigger: 'webhook', userId },
    ]);

    const [byAgent, byGroup, byContainer] = await Promise.all([
      topicModel.query({ agentId }),
      topicModel.query({ groupId }),
      topicModel.query({ containerId: sessionId }),
    ]);

    expect(byAgent.items).toEqual([expect.objectContaining({ id: 't-agent', trigger: 'webhook' })]);
    expect(byGroup.items).toEqual([expect.objectContaining({ id: 't-group', trigger: 'webhook' })]);
    expect(byContainer.items).toEqual([
      expect.objectContaining({ id: 't-container', trigger: 'webhook' }),
    ]);
  });

  it('returns a null trigger for an ordinary chat topic', async () => {
    await serverDB.insert(topics).values({ agentId, id: 't-chat', userId });

    const { items } = await topicModel.query({ agentId });

    expect(items).toEqual([expect.objectContaining({ id: 't-chat', trigger: null })]);
  });
});

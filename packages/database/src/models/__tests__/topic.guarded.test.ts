// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { topics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { TopicModel } from '../topic';

const serverDB: LobeChatDatabase = await getTestDB();
const userId = 'topic-guarded-user';
const topicModel = new TopicModel(serverDB, userId);

describe('findGuardedTopics', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.insert(users).values({ id: userId });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('reports what the previous engine may not write to, and nothing else', async () => {
    const own = await topicModel.create({ title: 'own' });
    const go = await topicModel.create({ metadata: { harness: 'go-v1' }, title: 'go' });
    await serverDB.insert(users).values({ id: 'guarded-stranger' }).onConflictDoNothing();
    await serverDB.insert(topics).values([
      { id: 'topic-guarded-visitor', senderId: 'visitor-user-x', userId },
      { id: 'topic-guarded-foreign', metadata: { harness: 'go-v1' }, userId: 'guarded-stranger' },
    ]);
    const ids = [own.id, go.id, 'topic-guarded-visitor', 'topic-guarded-foreign', 'missing'];
    const found = await topicModel.findGuardedTopics(ids);
    expect(Object.fromEntries(found.map(({ id, visitor }) => [id, visitor]))).toEqual({
      [go.id]: false,
      'topic-guarded-visitor': true,
    });
  });

  it('answers an empty id list without reading the table', async () => {
    expect(await topicModel.findGuardedTopics([])).toEqual([]);
  });

});

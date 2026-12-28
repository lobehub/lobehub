import type { HarnessChange } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agents, chatGroups, messages, topics, users } from '../../schemas';
import { AgentModel } from '../agent';
import { TopicModel } from '../topic';

const db = await getTestDB();
const userId = 'harness-ownership-user';
const agentId = 'harness-ownership-agent';
const change: HarnessChange = { at: '2026-12-28T00:00:00.000Z', by: userId, source: 'user' };
const later: HarnessChange = { ...change, at: '2026-12-29T00:00:00.000Z', source: 'dc' };
const model = new AgentModel(db, userId);
const topicModel = new TopicModel(db, userId);

const chatConfig = async (id = agentId) =>
  (await db.select().from(agents).where(eq(agents.id, id)))[0].chatConfig;
const metadata = async (id: string) =>
  (await db.select().from(topics).where(eq(topics.id, id)))[0].metadata;

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ chatConfig: { historyCount: 3 }, id: agentId, userId });
});
afterEach(async () => {
  await db.delete(users);
});

describe('the engine chosen for an agent', () => {
  it('is set once, with who chose it and when', async () => {
    expect(await model.setNewTopicHarness(agentId, 'legacy', change)).toEqual([]);
    expect(await model.setNewTopicHarness(agentId, 'go-v1', change)).toHaveLength(1);
    expect(await model.setNewTopicHarness(agentId, 'go-v1', later)).toEqual([]);
    expect(await chatConfig()).toEqual({
      historyCount: 3,
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: change,
    });
    expect(
      await new AgentModel(db, 'someone').setNewTopicHarness(agentId, 'legacy', later),
    ).toEqual([]);
    expect(await model.setNewTopicHarness(agentId, 'legacy', later)).toHaveLength(1);
    expect(await chatConfig()).toMatchObject({
      newTopicHarness: 'legacy',
      newTopicHarnessChange: later,
    });
  });

  it('is set on an agent without a config', async () => {
    await db.update(agents).set({ chatConfig: null }).where(eq(agents.id, agentId));
    await model.setNewTopicHarness(agentId, 'go-v1', change);
    expect(await chatConfig()).toEqual({
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: change,
    });
  });

  it('is not changed by a client that sends the whole config back', async () => {
    const stale = { historyCount: 5, newTopicHarness: 'legacy' as const };
    await model.setNewTopicHarness(agentId, 'go-v1', change);
    const kept = { newTopicHarness: 'go-v1', newTopicHarnessChange: change };

    await model.updateConfig(agentId, { chatConfig: stale });
    expect(await chatConfig()).toEqual({ historyCount: 5, ...kept });
    await model.update(agentId, { chatConfig: { historyCount: 7 } });
    expect(await chatConfig()).toEqual({ historyCount: 7, ...kept });
    await model.update(agentId, { chatConfig: null });
    expect(await chatConfig()).toEqual(kept);

    await model.setNewTopicHarness(agentId, 'legacy', later);
    await model.updateConfig(agentId, { chatConfig: { newTopicHarness: 'go-v1' } });
    expect((await chatConfig())?.newTopicHarness).toBe('legacy');
  });

  it('is not taken by a new agent or a copy', async () => {
    await model.setNewTopicHarness(agentId, 'go-v1', change);
    const copy = await model.duplicate(agentId);
    expect(await chatConfig(copy!.agentId)).toEqual({ historyCount: 3 });
    const sent = { historyCount: 1, newTopicHarness: 'go-v1' as const };
    const created = await model.create({ chatConfig: sent });
    const [batch] = await model.batchCreate([{ chatConfig: sent }]);
    expect([created.chatConfig, batch.chatConfig]).toEqual([
      { historyCount: 1 },
      { historyCount: 1 },
    ]);
  });
});

describe('the engine a topic was moved to', () => {
  it('is recorded once, and no other write of the metadata changes it', async () => {
    const topic = await topicModel.create({ agentId, metadata: { workingDirectory: '/repo' } });
    await topicModel.updateMetadata(topic.id, {
      harness: 'go-v1',
      harnessUpgrade: later,
      model: 'm',
    });
    expect(await metadata(topic.id)).toEqual({ model: 'm', workingDirectory: '/repo' });

    expect(await topicModel.upgradeHarness(topic.id, change)).toHaveLength(1);
    expect(await topicModel.upgradeHarness(topic.id, later)).toEqual([]);
    const bound = { harness: 'go-v1', harnessUpgrade: change };
    await topicModel.updateMetadata(topic.id, { harness: 'legacy', harnessUpgrade: later });
    expect(await metadata(topic.id)).toEqual({
      ...bound,
      model: 'm',
      workingDirectory: '/repo',
    });
    await topicModel.update(topic.id, { metadata: { workingDirectory: '/other' } });
    expect(await metadata(topic.id)).toMatchObject({ ...bound, workingDirectory: '/other' });
  });

  it('is never the one of a group or of another user', async () => {
    await db.insert(chatGroups).values({ id: 'harness-ownership-group', userId });
    const group = await topicModel.create({ groupId: 'harness-ownership-group' });
    const own = await topicModel.create({ agentId });
    expect(await topicModel.upgradeHarness(group.id, change)).toEqual([]);
    expect(await new TopicModel(db, 'someone').upgradeHarness(own.id, change)).toEqual([]);
    expect(await topicModel.upgradeHarness(own.id, change)).toHaveLength(1);
  });

  it('gives back only a bound topic in which nothing happened', async () => {
    const bound = (extra = {}) =>
      topicModel.create({ agentId, metadata: { harness: 'go-v1', ...extra } });
    const unused = await bound({ workingDirectory: '/repo' });
    const used = await bound();
    const moved = await topicModel.create({ agentId });
    await topicModel.upgradeHarness(moved.id, change);
    await db.insert(messages).values({ content: 'hi', role: 'user', topicId: used.id, userId });

    expect(await topicModel.releaseUnusedHarness(unused.id)).toHaveLength(1);
    expect(await topicModel.releaseUnusedHarness(unused.id)).toEqual([]);
    expect(await metadata(unused.id)).toEqual({ workingDirectory: '/repo' });
    expect(await topicModel.releaseUnusedHarness(used.id)).toEqual([]);
    expect(await topicModel.releaseUnusedHarness(moved.id)).toEqual([]);
  });
});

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
    const forNewTopics = { newTopicHarness: 'go-v1', newTopicHarnessChange: change };
    expect(await model.setHarnessMode(agentId, 'new-topics', change)).toHaveLength(1);
    expect(await model.setHarnessMode(agentId, 'new-topics', later)).toEqual([]);
    expect(await chatConfig()).toEqual({ historyCount: 3, ...forNewTopics });

    expect(await model.setHarnessMode(agentId, 'always-new', later)).toHaveLength(1);
    expect(await chatConfig()).toEqual({
      allTopicsHarnessChange: { at: later.at, to: 'go-v1' },
      harnessForAllTopics: true,
      historyCount: 3,
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: later,
    });
    // What it said about all of its topics still counts for those that exist.
    expect(await model.setHarnessMode(agentId, 'new-topics', change)).toHaveLength(1);
    expect(await chatConfig()).toEqual({
      allTopicsHarnessChange: { at: later.at, to: 'go-v1' },
      historyCount: 3,
      ...forNewTopics,
    });
    expect(
      await new AgentModel(db, 'someone').setHarnessMode(agentId, 'always-old', later),
    ).toEqual([]);
  });

  it.each(['always-old', 'always-new'] as const)(
    'counts again when %s is chosen once more, also on an agent that never had a setting',
    async (mode) => {
      const to = mode === 'always-old' ? 'legacy' : 'go-v1';
      for (const each of [change, later]) {
        expect(await model.setHarnessMode(agentId, mode, each)).toHaveLength(1);
        expect(await chatConfig()).toMatchObject({
          allTopicsHarnessChange: { at: each.at, to },
          newTopicHarness: to,
          newTopicHarnessChange: each,
        });
      }
    },
  );

  it('does not change for somebody who only knows on and off and asks for what it has', async () => {
    const set = (mode: 'always-old' | 'new-topics', by: HarnessChange) =>
      model.setHarnessMode(agentId, mode, by, { restate: false });
    await model.setHarnessMode(agentId, 'always-new', change);
    expect(await set('new-topics', later)).toEqual([]);
    expect((await chatConfig())?.harnessForAllTopics).toBe(true);
    expect(await set('always-old', later)).toHaveLength(1);
    expect(await set('always-old', change)).toEqual([]);
    expect(await chatConfig()).toMatchObject({
      allTopicsHarnessChange: { at: later.at, to: 'legacy' },
      newTopicHarnessChange: later,
    });
    expect(await set('new-topics', change)).toHaveLength(1);
  });

  it('is recorded when somebody who only knows on and off turns off an agent nobody chose for', async () => {
    const off = { restate: false };
    expect(await model.setHarnessMode(agentId, 'always-old', change, off)).toHaveLength(1);
    expect(await chatConfig()).toMatchObject({
      allTopicsHarnessChange: { at: change.at, to: 'legacy' },
      newTopicHarness: 'legacy',
      newTopicHarnessChange: change,
    });
    expect(await model.setHarnessMode(agentId, 'always-old', later, off)).toEqual([]);
  });

  it('keeps when an agent was turned off before there were three options', async () => {
    const off = { newTopicHarness: 'legacy' as const, newTopicHarnessChange: change };
    await db.update(agents).set({ chatConfig: off }).where(eq(agents.id, agentId));
    await model.setHarnessMode(agentId, 'new-topics', later);
    expect(await chatConfig()).toEqual({
      allTopicsHarnessChange: { at: change.at, to: 'legacy' },
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: later,
    });
  });

  it('is set on an agent without a config', async () => {
    await db.update(agents).set({ chatConfig: null }).where(eq(agents.id, agentId));
    await model.setHarnessMode(agentId, 'new-topics', change);
    expect(await chatConfig()).toEqual({
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: change,
    });
  });

  it('is not changed by a client that sends the whole config back', async () => {
    const stale = { historyCount: 5, newTopicHarness: 'legacy' as const };
    await model.setHarnessMode(agentId, 'always-new', change);
    const kept = {
      allTopicsHarnessChange: { at: change.at, to: 'go-v1' },
      harnessForAllTopics: true,
      newTopicHarness: 'go-v1',
      newTopicHarnessChange: change,
    };

    await model.updateConfig(agentId, { chatConfig: stale });
    expect(await chatConfig()).toEqual({ historyCount: 5, ...kept });
    await model.update(agentId, { chatConfig: { historyCount: 7 } });
    expect(await chatConfig()).toEqual({ historyCount: 7, ...kept });
    await model.update(agentId, { chatConfig: null });
    expect(await chatConfig()).toEqual(kept);

    await model.setHarnessMode(agentId, 'always-old', later);
    await model.updateConfig(agentId, { chatConfig: { newTopicHarness: 'go-v1' } });
    expect((await chatConfig())?.newTopicHarness).toBe('legacy');
  });

  it('is not taken by a new agent or a copy', async () => {
    await model.setHarnessMode(agentId, 'always-new', change);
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

    // Choosing changes what the next round uses, not what the last one had.
    expect(await topicModel.switchHarness(topic.id, 'go-v1', change)).toHaveLength(1);
    const chosen = { harnessUpgrade: { ...change, to: 'go-v1' } };
    expect(await metadata(topic.id)).toEqual({ ...chosen, model: 'm', workingDirectory: '/repo' });
    await topicModel.recordHarness(topic.id, { harness: 'go-v1' });
    const bound = { harness: 'go-v1', ...chosen };
    await topicModel.updateMetadata(topic.id, { harness: 'legacy', harnessUpgrade: later });
    expect(await metadata(topic.id)).toEqual({ ...bound, model: 'm', workingDirectory: '/repo' });
    await topicModel.update(topic.id, { metadata: { workingDirectory: '/other' } });
    expect(await metadata(topic.id)).toMatchObject({ ...bound, workingDirectory: '/other' });

    await topicModel.switchHarness(topic.id, 'legacy', later);
    await topicModel.recordHarness(topic.id, { harness: 'legacy' });
    await topicModel.update(topic.id, { metadata: { workingDirectory: '/last' } });
    expect(await metadata(topic.id)).toMatchObject({
      harness: 'legacy',
      harnessUpgrade: { ...later, to: 'legacy' },
      workingDirectory: '/last',
    });
  });

  it('is recorded with the setting of the agent that brought it, once', async () => {
    const topic = await topicModel.create({ agentId });
    const brought = { at: change.at, by: agentId, source: 'agent' as const, to: 'go-v1' as const };
    await topicModel.recordHarness(topic.id, { harness: 'legacy' });
    expect(await metadata(topic.id)).toBeNull();
    await topicModel.recordHarness(topic.id, { change: brought, harness: 'go-v1' });
    await topicModel.recordHarness(topic.id, {
      change: { ...brought, at: later.at },
      harness: 'go-v1',
    });
    expect(await metadata(topic.id)).toEqual({ harness: 'go-v1', harnessUpgrade: brought });
  });

  it('is never the one of a group or of another user', async () => {
    await db.insert(chatGroups).values({ id: 'harness-ownership-group', userId });
    const group = await topicModel.create({ groupId: 'harness-ownership-group' });
    const own = await topicModel.create({ agentId });
    expect(await topicModel.switchHarness(group.id, 'go-v1', change)).toEqual([]);
    const stranger = new TopicModel(db, 'someone');
    expect(await stranger.switchHarness(own.id, 'go-v1', change)).toEqual([]);
    expect(await topicModel.switchHarness(own.id, 'go-v1', change)).toHaveLength(1);
  });

  it('gives back only a bound topic in which nothing happened', async () => {
    const bound = (extra = {}) =>
      topicModel.create({ agentId, metadata: { harness: 'go-v1', ...extra } });
    const unused = await bound({ workingDirectory: '/repo' });
    const used = await bound();
    const moved = await topicModel.create({ agentId });
    await topicModel.switchHarness(moved.id, 'go-v1', change);
    await topicModel.recordHarness(moved.id, { harness: 'go-v1' });
    await db.insert(messages).values({ content: 'hi', role: 'user', topicId: used.id, userId });

    expect(await topicModel.releaseUnusedHarness(unused.id)).toHaveLength(1);
    expect(await topicModel.releaseUnusedHarness(unused.id)).toEqual([]);
    expect(await metadata(unused.id)).toEqual({ workingDirectory: '/repo' });
    expect(await topicModel.releaseUnusedHarness(used.id)).toEqual([]);
    expect(await topicModel.releaseUnusedHarness(moved.id)).toEqual([]);
  });
});

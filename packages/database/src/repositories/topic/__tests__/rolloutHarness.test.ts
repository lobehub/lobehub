import { type HarnessRollout, rolloutDraw } from '@lobechat/const/harness';
import type { ChatTopicMetadata, LobeAgentChatConfig } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { TopicModel } from '../../../models/topic';
import { agents, messages, topics, users } from '../../../schemas';
import { registerGoEngine } from '../../../utils/agentEngine';
import { TopicImporterRepo } from '../../topicImporter';
import { TopicRepository } from '../index';

const db = await getTestDB();
const userId = 'rollout-user';
const agentId = 'rollout-agent';
const model = new TopicModel(db, userId);
const repo = new TopicRepository(db, userId);

const all: HarnessRollout = { 'existing-topics': 0, 'new-topics': 100 };
const none: HarnessRollout = { 'existing-topics': 100, 'new-topics': 0 };
const brought = {
  harness: 'go-v1',
  harnessUpgrade: { at: expect.any(String), by: 'new-topics', source: 'rollout', to: 'go-v1' },
};
const change = { at: '2026-12-29T00:00:00.000Z', by: userId, source: 'user' as const };

const setAgent = (values: Partial<typeof agents.$inferInsert>) =>
  db.update(agents).set(values).where(eq(agents.id, agentId));
const metadataOf = async (id: string) =>
  (await db.select().from(topics).where(eq(topics.id, id)))[0].metadata;
const create = async (follow: boolean | HarnessRollout, extra: object = {}, id?: string) =>
  (await model.create({ agentId, followAgentEngine: follow, title: 'New', ...extra }, id)).metadata;

beforeEach(async () => {
  registerGoEngine(() => true);
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
});
afterEach(async () => {
  registerGoEngine();
  await db.delete(users);
});

describe('a new topic in the rollout', () => {
  it('is brought to the Go engine when its place is below the share, and says so', async () => {
    const id = 'tpc_rollout_place';
    const place = rolloutDraw(id);
    const share = (percent: number) => ({ ...none, 'new-topics': percent });
    expect(await create(share(place), {}, id)).toBeNull();
    await db.delete(topics);
    expect(await create(share(place + 0.001), {}, id)).toEqual(brought);
  });

  it('keeps what else it is created with', async () => {
    expect(await create(all, { metadata: { workingDirectory: '/repo' } })).toEqual({
      ...brought,
      workingDirectory: '/repo',
    });
    const [first, second] = await repo.batchCreate([
      { agentId, followAgentEngine: all, title: 'A' },
      { followAgentEngine: all, title: 'Without an agent' },
    ]);
    expect(first.metadata).toMatchObject(brought);
    expect(second.metadata).toBeNull();
  });

  it.each<[string, HarnessRollout | boolean]>([
    ['the share is 0', none],
    ['the caller has no share', true],
    ['the caller cannot follow the engine', false],
  ])('is not brought when %s', async (_, follow) => {
    expect(await create(follow)).toBeNull();
  });

  it.each<[string, Partial<typeof agents.$inferInsert>]>([
    [
      'was turned off',
      { chatConfig: { newTopicHarness: 'legacy', newTopicHarnessChange: change } },
    ],
    [
      'runs its own engine',
      { agencyConfig: { heterogeneousProvider: { type: 'codex' } } as never },
    ],
    ['is a graph', { agencyConfig: { enableGraphMode: true, graph: { nodes: [] } } as never }],
  ])('is not brought when its agent %s', async (_, values) => {
    await setAgent(values);
    expect(await create(all)).toBeNull();
  });

  it('is one of its agent, not of the rollout, when that is set to the engine', async () => {
    await setAgent({ chatConfig: { newTopicHarness: 'go-v1', newTopicHarnessChange: change } });
    expect(await create(all)).toEqual({ harness: 'go-v1' });
    expect(await create(none)).toEqual({ harness: 'go-v1' });
  });

  it('is imported like any other', async () => {
    const { topicId } = await new TopicImporterRepo(db, userId).importTopic({
      agentId,
      data: JSON.stringify({
        messages: [{ content: 'Hi', role: 'user' }],
        title: 'Imported',
        version: '1.0',
      }),
      followAgentEngine: all,
    });
    expect(await metadataOf(topicId)).toMatchObject(brought);
  });
});

describe('a copy in the rollout', () => {
  const source = async (metadata: ChatTopicMetadata | null, chatConfig?: LobeAgentChatConfig) => {
    if (chatConfig) await setAgent({ chatConfig });
    const { id } = await model.create({ agentId, title: 'Source' });
    await db.update(topics).set({ metadata }).where(eq(topics.id, id));
    const messageId = `msg_${id}`;
    await db
      .insert(messages)
      .values({ content: 'Hi', id: messageId, role: 'user', topicId: id, userId });
    return { id, messageId };
  };
  const copies = async (metadata: ChatTopicMetadata | null, follow: HarnessRollout) => {
    const { id, messageId } = await source(metadata);
    const whole = await repo.duplicate(id, undefined, { followAgentEngine: follow });
    const branch = await repo.branchAtMessage(id, messageId, {
      content: 'Edited',
      followAgentEngine: follow,
    });
    return [whole.topic.metadata, branch!.topic.metadata];
  };
  const upgrade = { at: change.at, by: 'existing-topics', source: 'rollout', to: 'go-v1' } as const;

  it('keeps that a share brought its source, whatever the share is now', async () => {
    for (const metadata of await copies({ harness: 'go-v1', harnessUpgrade: upgrade }, none))
      expect(metadata).toMatchObject({ harness: 'go-v1', harnessUpgrade: upgrade });
  });

  it('is judged like a new topic when nobody chose for its source', async () => {
    for (const metadata of await copies(null, all)) expect(metadata).toMatchObject(brought);
    for (const metadata of await copies(null, none))
      expect(metadata?.harness ?? 'legacy').toBe('legacy');
  });

  it('is not brought back when its user left the engine', async () => {
    const left = { ...change, to: 'legacy' as const };
    for (const metadata of await copies({ harness: 'legacy', harnessUpgrade: left }, all)) {
      expect(metadata?.harness ?? 'legacy').toBe('legacy');
      expect(metadata?.harnessUpgrade).toEqual(left);
    }
  });
});

describe('what a share brought', () => {
  it('is undecided again when nothing was said and the engine cannot take the first round', async () => {
    const { id } = await model.create({ agentId, followAgentEngine: all, title: 'Empty' });
    expect(await model.releaseUnusedHarness(id)).toHaveLength(1);
    expect(await metadataOf(id)).toEqual({});
  });

  it('does not write over a switch of its user', async () => {
    const { id } = await model.create({ agentId, title: 'Old' });
    const left = { ...change, to: 'legacy' as const };
    await model.switchHarness(id, 'legacy', change);
    await model.recordHarness(id, {
      change: { ...change, by: 'existing-topics', source: 'rollout', to: 'go-v1' },
      harness: 'go-v1',
    });
    expect(await metadataOf(id)).toEqual({ harnessUpgrade: left });
  });
});

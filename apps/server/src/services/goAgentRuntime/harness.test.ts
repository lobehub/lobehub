// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';
import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, chatGroups, topics, users } from '@/database/schemas';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { readTopicHarness, setAgentHarness, switchTopicHarness } from './harness';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: vi.fn(() => ({ 'existing-topics': 0, 'new-topics': 0 })),
  isAgentRuntimeOpenForNewTopics: vi.fn(),
  isAgentRuntimeSwitchUnreadable: vi.fn(),
}));
vi.mock('@/server/modules/GoAgentRuntime/configuration', () => ({
  readGoAgentRuntimeDeployment: vi.fn(),
}));

const db = await getTestDB();
const owner = 'harness-owner';
const other = 'harness-other';
const user = { by: owner, source: 'user' as const };
const operator = { by: 'operator-1', source: 'dc' as const };
const agentId = 'harness-agent';

const configOf = async (id: string) =>
  (await db.select().from(agents).where(eq(agents.id, id)))[0].chatConfig;
const metadataOf = async (id: string) =>
  (await db.select().from(topics).where(eq(topics.id, id)))[0].metadata;

beforeEach(async () => {
  vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(true);
  vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(false);
  vi.mocked(readGoAgentRuntimeDeployment).mockReturnValue({} as never);
  await db.insert(users).values([{ id: owner }, { id: other }]);
  await db.insert(agents).values([
    { id: agentId, userId: owner },
    { id: 'harness-external', model: 'codex', userId: owner },
    { id: 'harness-deleted', isDeleted: true, userId: owner },
  ]);
  await db.insert(chatGroups).values({ id: 'harness-group', userId: owner });
  await db.insert(topics).values([
    { agentId, id: 'harness-topic', metadata: { workingDirectory: '/repo' }, userId: owner },
    { agentId, id: 'harness-started', metadata: { harness: 'go-v1' }, userId: owner },
    { agentId, groupId: 'harness-group', id: 'harness-in-group', userId: owner },
    { agentId: 'harness-external', id: 'harness-in-external', userId: owner },
    { id: 'harness-without-agent', userId: owner },
  ]);
});
afterEach(async () => {
  await db.delete(users);
});

describe('setAgentHarness', () => {
  it('records who turned it on and off, and does nothing the second time', async () => {
    const on = await setAgentHarness(db, { actor: user, agentId, enabled: true });
    expect(on).toEqual({
      agentId,
      change: { at: expect.any(String), ...user },
      changed: true,
      enabled: true,
      mode: 'new-topics',
    });
    expect(await setAgentHarness(db, { actor: operator, agentId, enabled: true })).toEqual({
      ...on,
      changed: false,
    });
    const off = await setAgentHarness(db, { actor: operator, agentId, enabled: false });
    expect(off).toMatchObject({
      change: operator,
      changed: true,
      enabled: false,
      mode: 'always-old',
    });
    expect(await configOf(agentId)).toEqual({
      allTopicsHarnessChange: { at: off.change!.at, to: 'legacy' },
      newTopicHarness: 'legacy',
      newTopicHarnessChange: off.change,
    });
    expect(await setAgentHarness(db, { actor: operator, agentId, enabled: false })).toMatchObject({
      change: off.change,
      changed: false,
    });
  });

  it('takes the three options, and the topics that were switched since with the same one again', async () => {
    const choose = (mode: 'always-new' | 'always-old' | 'new-topics') =>
      setAgentHarness(db, { actor: operator, agentId, mode });
    const engineOf = async () => (await readTopicHarness(db, 'harness-topic')).nextEngine;

    // An agent nobody set, in which a topic was switched by itself.
    await switchTopicHarness(db, { actor: user, engine: 'go-v1', topicId: 'harness-topic' });
    expect(await choose('always-old')).toMatchObject({ changed: true, mode: 'always-old' });
    expect(await engineOf()).toBe('legacy');

    expect(await choose('always-new')).toMatchObject({ enabled: true, mode: 'always-new' });
    expect(await engineOf()).toBe('go-v1');
    await switchTopicHarness(db, { actor: user, engine: 'legacy', topicId: 'harness-topic' });
    expect(await engineOf()).toBe('legacy');
    expect(await choose('always-new')).toMatchObject({ changed: true });
    expect(await engineOf()).toBe('go-v1');

    expect(await choose('new-topics')).toMatchObject({ changed: true, mode: 'new-topics' });
    expect(await choose('new-topics')).toMatchObject({ changed: false });
    expect(await engineOf()).toBe('go-v1');
    // Old clients and an older Develop Center only say on. The third option stays.
    await choose('always-new');
    expect(await setAgentHarness(db, { actor: user, agentId, enabled: true })).toMatchObject({
      changed: false,
      mode: 'always-new',
    });
  });

  it('writes that an agent nobody ever set is turned off, which keeps it out of the rollout', async () => {
    const off = await setAgentHarness(db, { actor: operator, agentId, mode: 'always-old' });
    expect(off).toMatchObject({ changed: true, mode: 'always-old' });
    expect(await configOf(agentId)).toMatchObject({
      newTopicHarness: 'legacy',
      newTopicHarnessChange: operator,
    });
  });

  it('leaves it to whoever may edit the agent, not only to its creator', async () => {
    const actor = { by: other, source: 'user' as const };
    expect(await setAgentHarness(db, { actor, agentId, enabled: true })).toMatchObject({
      change: actor,
      enabled: true,
    });
  });

  it('is saved on a server without the engine', async () => {
    vi.mocked(readGoAgentRuntimeDeployment).mockReturnValue(undefined);
    for (const enabled of [true, false])
      expect(await setAgentHarness(db, { actor: user, agentId, enabled })).toMatchObject({
        changed: true,
        enabled,
      });
  });

  it.each([
    ['harness-external', 'external_agent'],
    ['harness-deleted', 'not_found'],
  ])('refuses %s: %s', async (id, reason) => {
    await expect(
      setAgentHarness(db, { actor: operator, agentId: id, enabled: true }),
    ).rejects.toMatchObject({ reason });
  });
});

describe('switchTopicHarness', () => {
  const change = (
    topicId: string,
    engine: 'go-v1' | 'legacy' = 'go-v1',
    actor: typeof operator | typeof user = user,
  ) => switchTopicHarness(db, { actor, engine, topicId });

  it('moves a topic there and back, and records who did it', async () => {
    const moved = await change('harness-topic');
    expect(moved).toEqual({
      change: { at: expect.any(String), to: 'go-v1', ...user },
      changed: true,
      engine: 'legacy',
      nextEngine: 'go-v1',
      paused: false,
      topicId: 'harness-topic',
      waitingFor: [],
    });
    // The engine itself changes with the next round.
    expect(await metadataOf('harness-topic')).toEqual({
      harnessUpgrade: moved.change,
      workingDirectory: '/repo',
    });
    expect(await change('harness-topic', 'go-v1', operator)).toEqual({ ...moved, changed: false });
    expect(await change('harness-topic', 'legacy', operator)).toMatchObject({
      change: { to: 'legacy', ...operator },
      changed: true,
      nextEngine: 'legacy',
    });
  });

  it('switches a topic that started on Go', async () => {
    expect(await change('harness-started')).toMatchObject({ changed: false, change: undefined });
    expect(await change('harness-started', 'legacy')).toMatchObject({
      changed: true,
      engine: 'go-v1',
      nextEngine: 'legacy',
    });
  });

  it('takes over from the rollout, also where that has the same engine', async () => {
    const harnessUpgrade = {
      at: '2026-12-29T00:00:00.000Z',
      by: 'new-topics',
      source: 'rollout' as const,
      to: 'go-v1' as const,
    };
    const brought = () =>
      db
        .update(topics)
        .set({ metadata: { harness: 'go-v1', harnessUpgrade } })
        .where(eq(topics.id, 'harness-started'));
    await brought();
    expect(await readTopicHarness(db, 'harness-started')).toMatchObject({
      change: harnessUpgrade,
      nextEngine: 'go-v1',
    });
    expect(await change('harness-started', 'go-v1')).toMatchObject({ change: user, changed: true });
    await brought();
    expect(await change('harness-started', 'legacy')).toMatchObject({
      change: { ...user, to: 'legacy' },
      nextEngine: 'legacy',
    });
  });

  it('records that a topic stays, which keeps it out of the rollout', async () => {
    expect(await change('harness-topic', 'legacy')).toMatchObject({
      change: { ...user, to: 'legacy' },
      changed: true,
      nextEngine: 'legacy',
    });
    expect(await change('harness-topic', 'legacy')).toMatchObject({ changed: false });
  });

  it('is later than the setting of the agent, also when that server had a fast clock', async () => {
    const at = new Date(Date.now() + 60_000).toISOString();
    await db
      .update(agents)
      .set({
        chatConfig: {
          allTopicsHarnessChange: { at, to: 'go-v1' },
          harnessForAllTopics: true,
          newTopicHarness: 'go-v1',
        },
      })
      .where(eq(agents.id, agentId));
    expect((await readTopicHarness(db, 'harness-topic')).nextEngine).toBe('go-v1');
    expect(await change('harness-topic', 'legacy')).toMatchObject({ nextEngine: 'legacy' });
  });

  it('names the round that has to end first', async () => {
    const operation = {
      agentId,
      appContext: {},
      status: 'waiting_for_human' as const,
      topicId: 'harness-started',
      userId: owner,
    };
    const id = 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef';
    await db.insert(agentOperations).values([
      { ...operation, id },
      { ...operation, id: 'op_ended', status: 'done' },
    ]);
    expect(await readTopicHarness(db, 'harness-started')).toMatchObject({ waitingFor: [] });
    expect(await change('harness-started', 'legacy')).toMatchObject({ waitingFor: [id] });
    expect(await change('harness-started', 'go-v1')).toMatchObject({ waitingFor: [] });
  });

  it.each([
    ['harness-in-group', 'group'],
    ['harness-in-external', 'external_agent'],
    ['harness-without-agent', 'not_found'],
    ['harness-missing', 'not_found'],
  ])('refuses %s: %s', async (topicId, reason) => {
    await expect(change(topicId, 'go-v1', operator)).rejects.toMatchObject({
      cause: { data: { code: 'HarnessChangeRefused', reason } },
      reason,
    });
  });

  it('is saved while the engine is paused, and says so', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    expect(await change('harness-topic', 'go-v1', operator)).toMatchObject({
      changed: true,
      nextEngine: 'go-v1',
      paused: true,
    });
    // Nobody closed a switch that cannot be read.
    vi.mocked(isAgentRuntimeSwitchUnreadable).mockReturnValue(true);
    expect(await readTopicHarness(db, 'harness-topic')).toMatchObject({ paused: false });
  });

  it('is saved on a server without the engine, whatever its switch says', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    vi.mocked(readGoAgentRuntimeDeployment).mockReturnValue(undefined);
    expect(await change('harness-topic')).toMatchObject({ changed: true, paused: false });
    expect(await metadataOf('harness-topic')).toMatchObject({ harnessUpgrade: { to: 'go-v1' } });
  });
});

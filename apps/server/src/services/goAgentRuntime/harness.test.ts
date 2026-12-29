// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isAgentRuntimeOpenForNewTopics } from '@/business/server/agent-run/agentRuntimeAccess';
import { getTestDB } from '@/database/core/getTestDB';
import { agents, chatGroups, topics, users } from '@/database/schemas';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { setAgentHarness, upgradeTopicHarness } from './harness';

vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  isAgentRuntimeOpenForNewTopics: vi.fn(),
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
    });
    expect(await setAgentHarness(db, { actor: operator, agentId, enabled: true })).toEqual({
      ...on,
      changed: false,
    });
    const off = await setAgentHarness(db, { actor: operator, agentId, enabled: false });
    expect(off).toMatchObject({ change: operator, changed: true, enabled: false });
    expect(await configOf(agentId)).toEqual({
      newTopicHarness: 'legacy',
      newTopicHarnessChange: off.change,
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

describe('upgradeTopicHarness', () => {
  const upgrade = (topicId: string, actor: typeof operator | typeof user = user) =>
    upgradeTopicHarness(db, { actor, topicId });

  it('moves a topic once and records who did it', async () => {
    const moved = await upgrade('harness-topic');
    expect(moved).toEqual({
      changed: true,
      topicId: 'harness-topic',
      upgrade: { at: expect.any(String), ...user },
    });
    expect(await metadataOf('harness-topic')).toEqual({
      harness: 'go-v1',
      harnessUpgrade: moved.upgrade,
      workingDirectory: '/repo',
    });
    expect(await upgrade('harness-topic', operator)).toEqual({ ...moved, changed: false });
  });

  it('tells a topic that started on Go from one that was moved', async () => {
    expect(await upgrade('harness-started')).toEqual({
      changed: false,
      topicId: 'harness-started',
      upgrade: undefined,
    });
  });

  it.each([
    ['harness-in-group', 'group'],
    ['harness-in-external', 'external_agent'],
    ['harness-without-agent', 'not_found'],
    ['harness-missing', 'not_found'],
  ])('refuses %s: %s', async (topicId, reason) => {
    await expect(upgrade(topicId, operator)).rejects.toMatchObject({
      cause: { data: { code: 'HarnessChangeRefused', reason } },
      reason,
    });
  });

  it('moves nothing while the engine takes no new conversations', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    await expect(upgrade('harness-topic', operator)).rejects.toMatchObject({ reason: 'paused' });
    expect(await metadataOf('harness-topic')).toEqual({ workingDirectory: '/repo' });
  });

  it('is saved on a server without the engine, whatever its switch says', async () => {
    vi.mocked(isAgentRuntimeOpenForNewTopics).mockResolvedValue(false);
    vi.mocked(readGoAgentRuntimeDeployment).mockReturnValue(undefined);
    expect(await upgrade('harness-topic')).toMatchObject({ changed: true });
    expect(await metadataOf('harness-topic')).toMatchObject({ harness: 'go-v1' });
  });
});

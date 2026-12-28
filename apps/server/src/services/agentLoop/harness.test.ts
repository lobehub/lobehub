// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isLoopOpenForNewTopics, mayEnableLoop } from '@/business/server/agent-run/loopAccess';
import { getTestDB } from '@/database/core/getTestDB';
import { agents, chatGroups, topics, users } from '@/database/schemas';
import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { setAgentHarness, upgradeTopicHarness } from './harness';

vi.mock('@/business/server/agent-run/loopAccess', () => ({
  isLoopOpenForNewTopics: vi.fn(),
  mayEnableLoop: vi.fn(),
}));
vi.mock('@/server/modules/AgentLoop/configuration', () => ({ readLoopDeployment: vi.fn() }));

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
  vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(true);
  vi.mocked(mayEnableLoop).mockResolvedValue(true);
  vi.mocked(readLoopDeployment).mockReturnValue({} as never);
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

  it('lets a user turn it on for their own agents, when they are offered it', async () => {
    const turnOn = (by: string) =>
      setAgentHarness(db, { actor: { by, source: 'user' }, agentId, enabled: true });
    await expect(turnOn(other)).rejects.toMatchObject({ code: 'FORBIDDEN', reason: 'not_allowed' });
    vi.mocked(mayEnableLoop).mockResolvedValue(false);
    await expect(turnOn(owner)).rejects.toMatchObject({ reason: 'not_allowed' });
    expect(await configOf(agentId)).toBeNull();
  });

  it('lets an operator turn it on for any agent, and its user turn it off', async () => {
    vi.mocked(mayEnableLoop).mockResolvedValue(false);
    await setAgentHarness(db, { actor: operator, agentId, enabled: true });
    vi.mocked(readLoopDeployment).mockReturnValue(undefined);
    expect(await setAgentHarness(db, { actor: user, agentId, enabled: false })).toMatchObject({
      changed: true,
      enabled: false,
    });
  });

  it('refuses an agent or a server that cannot run it', async () => {
    const turnOn = (id: string) =>
      setAgentHarness(db, { actor: operator, agentId: id, enabled: true });
    await expect(turnOn('harness-external')).rejects.toMatchObject({ reason: 'external_agent' });
    await expect(turnOn('harness-deleted')).rejects.toMatchObject({ reason: 'not_found' });
    vi.mocked(readLoopDeployment).mockReturnValue(undefined);
    await expect(turnOn(agentId)).rejects.toMatchObject({ reason: 'unavailable' });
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

  it('asks a user to be offered the engine, unless the agent is set to it', async () => {
    vi.mocked(mayEnableLoop).mockResolvedValue(false);
    await expect(upgrade('harness-topic')).rejects.toMatchObject({ reason: 'not_allowed' });
    await setAgentHarness(db, { actor: operator, agentId, enabled: true });
    expect(await upgrade('harness-topic')).toMatchObject({ changed: true });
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
    vi.mocked(isLoopOpenForNewTopics).mockResolvedValue(false);
    await expect(upgrade('harness-topic', operator)).rejects.toMatchObject({ reason: 'paused' });
    expect(await metadataOf('harness-topic')).toEqual({ workingDirectory: '/repo' });
    vi.mocked(readLoopDeployment).mockReturnValue(undefined);
    await expect(upgrade('harness-topic')).rejects.toMatchObject({ reason: 'unavailable' });
  });
});

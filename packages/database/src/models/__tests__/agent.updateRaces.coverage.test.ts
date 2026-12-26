// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as renameHook from '@/business/server/channel/onAgentRenamed';

import { getTestDB } from '../../core/getTestDB';
import { agents, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';
import type { AgentModelContext } from '../agent/context';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'agent-update-races-cov-user';
const workspaceId = 'agent-update-races-cov-ws';
const personalAgentId = 'agent-update-races-cov-personal';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Update races WS',
    primaryOwnerId: userId,
    slug: workspaceId,
  });
  await serverDB.insert(agents).values({
    id: personalAgentId,
    name: 'Original name',
    title: 'Stable title',
    userId,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
});

describe('AgentModel name-only rename', () => {
  it('writes a changed name and reports it with the previous profile', async () => {
    const renamed = vi.spyOn(renameHook, 'onAgentRenamed');

    await new AgentModel(serverDB, userId).update(personalAgentId, { name: 'New name' });

    const stored = await serverDB.query.agents.findFirst({
      where: eq(agents.id, personalAgentId),
    });
    expect(stored?.name).toBe('New name');
    expect(stored?.title).toBe('Stable title');
    expect(renamed).toHaveBeenCalledTimes(1);
    expect(renamed).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: personalAgentId,
        previous: expect.objectContaining({ name: 'Original name', title: 'Stable title' }),
      }),
    );
  });

  it('stays quiet when the written name equals the stored one', async () => {
    const renamed = vi.spyOn(renameHook, 'onAgentRenamed');

    await new AgentModel(serverDB, userId).update(personalAgentId, { name: 'Original name' });

    const stored = await serverDB.query.agents.findFirst({
      where: eq(agents.id, personalAgentId),
    });
    expect(stored?.name).toBe('Original name');
    expect(renamed).not.toHaveBeenCalled();
  });
});

describe('AgentModel.updateConfig on a private fixed agent trashed mid-write', () => {
  it('writes nothing when the agent left scope before the row lock', async () => {
    const wsModel = new AgentModel(serverDB, userId, workspaceId);
    const agent = await wsModel.create({
      agencyConfig: { executionTarget: 'sandbox', executionTargetSelectionPolicy: 'fixed' },
      systemRole: 'Original prompt',
      title: 'Private fixed agent',
      visibility: 'private',
    });

    // Another tab trashes the agent after this write validated its target but before the
    // write pins itself to the still-private row.
    const ctx = (wsModel as unknown as { ctx: AgentModelContext }).ctx;
    const original = ctx.assertFixedExecutionTarget;
    let fired = false;
    vi.spyOn(ctx, 'assertFixedExecutionTarget').mockImplementation(async (...args) => {
      await original(...args);
      if (fired) return;
      fired = true;
      await new AgentModel(serverDB, userId, workspaceId).softDelete([agent.id], {
        deletedAt: new Date(),
      });
    });
    const renamed = vi.spyOn(renameHook, 'onAgentRenamed');

    await expect(
      wsModel.updateConfig(agent.id, { name: 'Renamed late', systemRole: 'Late prompt' }),
    ).resolves.toBeUndefined();

    expect(fired).toBe(true);
    expect(renamed).not.toHaveBeenCalled();
    const stored = await serverDB.query.agents.findFirst({ where: eq(agents.id, agent.id) });
    expect(stored?.isDeleted).toBe(true);
    expect(stored?.systemRole).toBe('Original prompt');
    expect(stored?.name).not.toBe('Renamed late');
    expect(stored?.visibility).toBe('private');
  });
});

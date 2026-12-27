// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { tasks, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { AgentModel } from '../agent';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'transfer-task-user';
const targetUserId = 'transfer-task-target-user';
const wsId1 = 'transfer-task-ws-1';
const wsId2 = 'transfer-task-ws-2';

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: targetUserId }]);
  await serverDB.insert(workspaces).values([
    { id: wsId1, name: 'WS 1', slug: 'ws-task-1', primaryOwnerId: userId },
    { id: wsId2, name: 'WS 2', slug: 'ws-task-2', primaryOwnerId: targetUserId },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await serverDB.delete(users);
});

describe('AgentModel.transferAgents task identifier reallocation', () => {
  it('reallocates seq and identifier when moving from personal to workspace with colliding identifiers', async () => {
    const personalModel = new AgentModel(serverDB, userId);
    const agent = await personalModel.create({ title: 'AIRI Helper' });

    const originalUpdatedAt = new Date('2026-07-01T11:16:06.000Z');

    // Target workspace already owns T-1 and T-2
    await serverDB.insert(tasks).values([
      {
        createdByUserId: targetUserId,
        id: 'ws-existing-t1',
        identifier: 'T-1',
        instruction: 'Existing workspace task 1',
        seq: 1,
        workspaceId: wsId1,
      },
      {
        createdByUserId: targetUserId,
        id: 'ws-existing-t2',
        identifier: 'T-2',
        instruction: 'Existing workspace task 2',
        seq: 2,
        workspaceId: wsId1,
      },
    ]);

    // Personal agent owns T-2 (collides with workspace T-2) and T-210
    await serverDB.insert(tasks).values([
      {
        assigneeAgentId: agent.id,
        createdByAgentId: agent.id,
        createdByUserId: userId,
        id: 'personal-t2',
        identifier: 'T-2',
        instruction: 'Personal task 2',
        seq: 2,
        updatedAt: originalUpdatedAt,
        workspaceId: null,
      },
      {
        assigneeAgentId: agent.id,
        createdByAgentId: agent.id,
        createdByUserId: userId,
        id: 'personal-t210',
        identifier: 'T-210',
        instruction: 'Personal task 210',
        seq: 210,
        updatedAt: originalUpdatedAt,
        workspaceId: null,
      },
    ]);

    await personalModel.transferAgents([agent.id], wsId1, userId, 'public');

    const [movedFirst] = await serverDB.select().from(tasks).where(eq(tasks.id, 'personal-t2'));
    const [movedSecond] = await serverDB.select().from(tasks).where(eq(tasks.id, 'personal-t210'));
    const [existingT2] = await serverDB.select().from(tasks).where(eq(tasks.id, 'ws-existing-t2'));

    expect(movedFirst.workspaceId).toBe(wsId1);
    expect(movedFirst.createdByUserId).toBe(userId);
    expect(movedFirst.visibility).toBe('public');
    expect(movedFirst.seq).toBe(3);
    expect(movedFirst.identifier).toBe('T-3');
    expect(movedFirst.updatedAt).toEqual(originalUpdatedAt);

    expect(movedSecond.workspaceId).toBe(wsId1);
    expect(movedSecond.seq).toBe(4);
    expect(movedSecond.identifier).toBe('T-4');
    expect(movedSecond.updatedAt).toEqual(originalUpdatedAt);

    expect(existingT2.identifier).toBe('T-2');
    expect(existingT2.seq).toBe(2);
  });

  it('reallocates seq and identifier when moving from workspace to personal with colliding identifiers', async () => {
    const wsModel = new AgentModel(serverDB, userId, wsId1);
    const agent = await wsModel.create({ title: 'Workspace Agent' });

    // Target personal scope already owns T-1 and T-2
    await serverDB.insert(tasks).values([
      {
        createdByUserId: userId,
        id: 'personal-existing-t1',
        identifier: 'T-1',
        instruction: 'Personal existing 1',
        seq: 1,
        workspaceId: null,
      },
      {
        createdByUserId: userId,
        id: 'personal-existing-t2',
        identifier: 'T-2',
        instruction: 'Personal existing 2',
        seq: 2,
        workspaceId: null,
      },
    ]);

    // Workspace agent owns T-2 (collides with personal T-2)
    await serverDB.insert(tasks).values({
      assigneeAgentId: agent.id,
      createdByUserId: userId,
      id: 'ws-agent-t2',
      identifier: 'T-2',
      instruction: 'Workspace agent task 2',
      seq: 2,
      workspaceId: wsId1,
    });

    await wsModel.transferAgents([agent.id], null, userId);

    const [moved] = await serverDB.select().from(tasks).where(eq(tasks.id, 'ws-agent-t2'));
    expect(moved.workspaceId).toBeNull();
    expect(moved.createdByUserId).toBe(userId);
    expect(moved.seq).toBe(3);
    expect(moved.identifier).toBe('T-3');
  });

  it('remaps checkpoint task references across moved tasks', async () => {
    const wsModel = new AgentModel(serverDB, userId, wsId1);
    const agent = await wsModel.create({ title: 'Checkpoint Agent' });

    await serverDB.insert(tasks).values({
      createdByUserId: targetUserId,
      id: 'ws2-existing-t1',
      identifier: 'T-1',
      instruction: 'Target existing',
      seq: 1,
      workspaceId: wsId2,
    });

    await serverDB.insert(tasks).values([
      {
        assigneeAgentId: agent.id,
        createdByUserId: userId,
        id: 'cp-parent',
        identifier: 'T-1',
        instruction: 'Parent',
        seq: 1,
        workspaceId: wsId1,
      },
      {
        assigneeAgentId: agent.id,
        config: {
          checkpoint: {
            tasks: {
              afterIds: ['T-1'],
              afterTasks: [{ id: 'cp-parent', identifier: 'T-1' }],
            },
          },
        },
        createdByUserId: userId,
        id: 'cp-child',
        identifier: 'T-2',
        instruction: 'Child',
        seq: 2,
        workspaceId: wsId1,
      },
    ]);

    await wsModel.transferAgents([agent.id], wsId2, targetUserId);

    const [parent] = await serverDB.select().from(tasks).where(eq(tasks.id, 'cp-parent'));
    const [child] = await serverDB.select().from(tasks).where(eq(tasks.id, 'cp-child'));

    expect(parent.identifier).toBe('T-2');
    expect(child.identifier).toBe('T-3');
    expect((child.config as any)?.checkpoint?.tasks).toEqual({
      afterIds: ['T-2'],
      afterTasks: [{ id: 'cp-parent', identifier: 'T-2' }],
    });
  });

  it('preserves seq and identifier when transferring within the same workspace', async () => {
    const wsModel = new AgentModel(serverDB, userId, wsId1);
    const agent = await wsModel.create({ title: 'Same WS Agent' });

    await serverDB.insert(tasks).values({
      assigneeAgentId: agent.id,
      createdByUserId: userId,
      id: 'same-ws-task',
      identifier: 'T-5',
      instruction: 'Same workspace task',
      seq: 5,
      workspaceId: wsId1,
    });

    await wsModel.transferAgents([agent.id], wsId1, targetUserId);

    const [task] = await serverDB.select().from(tasks).where(eq(tasks.id, 'same-ws-task'));
    expect(task.workspaceId).toBe(wsId1);
    expect(task.createdByUserId).toBe(targetUserId);
    expect(task.seq).toBe(5);
    expect(task.identifier).toBe('T-5');
  });
});

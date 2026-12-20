import { setImmediate as nextTurn } from 'node:timers/promises';

import { RequestTrigger } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { ResourcePermissionModel } from '@/database/models/resourcePermission';
import { agents, users, workspaceMembers, workspaces } from '@/database/schemas';
import * as permissions from '@/server/services/resourcePermission';
import { getScopePermissions } from '@/utils/rbac';

import { agentDirectory, delegationSelection, directoryChanged } from './agentDirectory';
import type { HostSources } from './sources';

vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    getUserPermissions = async () => getScopePermissions('AI_MODEL_INVOKE', ['OWNER']);
  },
}));

const db = await getTestDB();
const me = 'loop-directory-owner',
  other = 'loop-directory-other',
  workspaceId = 'loop-directory-scope';
const scope = { db, userId: me };
const workspace = { ...scope, workspaceId };
const api = {
  apiName: 'callAgent',
  executor: 'child',
  namespace: 'lobe-agent-management',
  scopes: ['builtin', 'builtin'],
};
const runner = 'agt_directory_runner';
const userAgent = 'agt_directory_mine';
const peer = 'agt_directory_peer';
const restricted = 'agt_directory_restricted';
const virtual = 'agt_directory_virtual';
const shared = 'agt_directory_shared';
const hidden = 'agt_directory_hidden';
const base = { agentId: runner, prompt: 'test', trigger: RequestTrigger.Chat };

beforeEach(async () => {
  await db.insert(users).values([{ id: me }, { id: other }]);
  await db
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Directory', slug: workspaceId, primaryOwnerId: other });
  await db.insert(workspaceMembers).values([
    { workspaceId, userId: me },
    { workspaceId, userId: other, role: 'owner' },
  ]);
  await db.insert(agents).values([
    { id: runner, userId: me, title: 'Current' },
    { id: userAgent, userId: me, title: 'Stored name', systemRole: 'private instructions' },
    { id: peer, userId: other, title: 'Other personal' },
    { id: virtual, userId: me, title: 'Group-only', virtual: true },
    { id: shared, workspaceId, userId: other, title: 'Permitted', visibility: 'public' },
    { id: restricted, workspaceId, userId: other, title: 'Restricted', visibility: 'private' },
    { id: hidden, workspaceId, userId: me, title: 'Caller private', visibility: 'private' },
  ]);
});
afterEach(async () => {
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(inArray(users.id, [me, other]));
});

describe('scoped delegation directory', () => {
  it('exposes only the checked targets of an explicit mention using current stored names', async () => {
    const requested = [userAgent, userAgent, peer, virtual, runner, shared].map((id) => ({
      id,
      name: 'untrusted alias',
    }));
    const selected = delegationSelection({ ...base, mentionedAgents: requested });
    const item = await agentDirectory(scope, runner, false, selected, [api]);
    expect(item).toMatchObject({ kind: 'catalog', origin: 'builtin-tools' });
    expect(JSON.parse(item!.text)).toEqual({
      currentAgentId: runner,
      mentionedAgents: [{ id: userAgent, name: null, title: 'Stored name' }],
    });
    expect(await directoryChanged(scope, runner, selected)).toBe(false);
    await db.update(agents).set({ title: 'Renamed' }).where(eq(agents.id, userAgent));
    expect(await directoryChanged(scope, runner, selected)).toBe(true);
    expect((await agentDirectory(scope, runner, false, selected, [api]))?.text).toContain(
      'Renamed',
    );
    await db.update(agents).set({ isDeleted: true }).where(eq(agents.id, userAgent));
    expect(await directoryChanged(scope, runner, selected)).toBe(true);
    expect(await agentDirectory(scope, runner, false, selected, [api])).toBeUndefined();
  });
  it('does not grant an ambient roster to a share, child, isolated group or model-only run', async () => {
    expect(delegationSelection({ ...base, trigger: RequestTrigger.AgentShare })).toBeUndefined();
    expect(delegationSelection({ ...base, parentOperationId: 'parent' })).toBeUndefined();
    expect(delegationSelection({ ...base, exclusivePluginIds: [] })).toBeUndefined();
    expect(delegationSelection({ ...base, appContext: { groupId: 'team' } })).toBeUndefined();
    expect(delegationSelection({ ...base, disableTools: true })).toBeUndefined();
    const selected = delegationSelection(base);
    expect(await agentDirectory(scope, runner, false, undefined, [api])).toBeUndefined();
    expect(
      await agentDirectory(scope, runner, false, selected, [
        { ...api, scopes: ['mcp', 'builtin'] },
      ]),
    ).toBeUndefined();
    expect(await agentDirectory(scope, runner, false, selected, [])).toBeUndefined();
    const enabled = await agentDirectory(scope, runner, false, selected, [api]);
    expect(JSON.parse(enabled!.text).availableAgents).toEqual([
      { id: userAgent, name: null, title: 'Stored name' },
    ]);
    expect(await agentDirectory(scope, runner, false, selected, [])).toBeUndefined();
  });
  it('bounds concurrent permission checks and preserves mention order across batches', async () => {
    const ids = Array.from({ length: 19 }, (_, n) => 'agt_dir_' + String(n).padStart(2, '0'));
    await db.insert(agents).values(
      ids.map((id) => ({
        id,
        workspaceId,
        userId: me,
        title: id,
        visibility: 'public' as const,
      })),
    );
    const original = permissions.canPerformResourceAction;
    let active = 0,
      peak = 0;
    const checks = vi
      .spyOn(permissions, 'canPerformResourceAction')
      .mockImplementation(async (input) => {
        peak = Math.max(peak, ++active);
        try {
          await nextTurn();
          return await original(input);
        } finally {
          active--;
        }
      });
    try {
      const selected: HostSources['delegation'] = { mentions: ids.toReversed() };
      const item = await agentDirectory(workspace, runner, true, selected, [api]);
      expect(JSON.parse(item!.text).mentionedAgents.map((row: { id: string }) => row.id)).toEqual(
        selected.mentions,
      );
      expect(checks).toHaveBeenCalledTimes(ids.length);
      expect(peak).toBe(8);
    } finally {
      checks.mockRestore();
    }
  });

  it('revalidates actual member permissions and never lists a private target to a shared caller', async () => {
    const acl = new ResourcePermissionModel(db, workspaceId);
    await acl.setAccessLevel('agent', shared, 'use', other);
    const selected: HostSources['delegation'] = {
      mentions: [userAgent, shared, restricted, hidden],
    };
    const item = await agentDirectory(workspace, runner, true, selected, [api]);
    expect(JSON.parse(item!.text).mentionedAgents.map((agent: { id: string }) => agent.id)).toEqual(
      [shared],
    );
    expect(await directoryChanged(workspace, runner, selected)).toBe(false);
    await acl.setAccessLevel('agent', shared, 'view', other);
    expect(await directoryChanged(workspace, runner, selected)).toBe(true);
    expect(await agentDirectory(workspace, runner, true, selected, [api])).toBeUndefined();
    expect((await agentDirectory(workspace, runner, false, selected, [api]))?.text).toContain(
      'Caller private',
    );
    await db
      .update(workspaceMembers)
      .set({ deletedAt: new Date() })
      .where(eq(workspaceMembers.userId, me));
    expect(await directoryChanged(workspace, runner, selected)).toBe(true);
    expect(await agentDirectory(workspace, runner, false, selected, [api])).toBeUndefined();
  });
});

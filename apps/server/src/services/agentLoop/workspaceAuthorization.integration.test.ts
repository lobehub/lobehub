import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  chatGroups,
  chatGroupsAgents,
  messages,
  resourcePermissions,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import { claim, decide } from './actions';
import * as materials from './materials';
import { deliverDecision } from './successor';
import { notices } from './toolNotices';
import { readCurrentPlan, withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  registerBrowserFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () => workerProfile(acquireRequest('one').capabilities)),
}));

const db = await getTestDB();
const workspaceId = 'ws_approval_versions',
  userId = 'acl-runner',
  owner = 'acl-owner',
  agentId = 'agt_acl_versions',
  groupId = 'group_acl_versions';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'loop-acl',
  LOOP_ENABLED_USERS: [userId],
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://127.0.0.1:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://127.0.0.1:10002',
};
const agent = { workspaceId, userId: owner, visibility: 'public' as const };
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_acl',
  'msg_acl_user',
  'msg_acl_assistant',
  agent,
);
const store = new TurnStore(db, deployment);
const grant = eq(resourcePermissions.resourceId, agentId);
const member = and(
  eq(workspaceMembers.workspaceId, workspaceId),
  eq(workspaceMembers.userId, userId),
);

describe('workspace grant revisions', () => {
  beforeEach(async () => {
    await db.insert(users).values([{ id: owner }, { id: userId }]);
    await db
      .insert(workspaces)
      .values({ id: workspaceId, primaryOwnerId: owner, slug: workspaceId, name: 'Test' });
    await db.insert(workspaceMembers).values([
      { workspaceId, userId: owner, role: 'owner' },
      { workspaceId, userId, role: 'member' },
    ]);
    await db
      .insert(agents)
      .values({ ...agent, id: agentId, chatConfig: { newTopicHarness: 'go-v1' } });
    await db
      .insert(resourcePermissions)
      .values({ workspaceId, resourceType: 'agent', resourceId: agentId, accessLevel: 'use' });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
    for (const id of [userId, owner]) await db.delete(users).where(eq(users.id, id));
  });

  it('rechecks execution permission after discovery and before committing a send', async () => {
    const build = materials.buildMaterials;
    const revoke = vi.spyOn(materials, 'buildMaterials').mockImplementationOnce(async (...args) => {
      const result = await build(...args);
      await db.update(resourcePermissions).set({ accessLevel: 'view' }).where(grant);
      return result;
    });
    await expect(send()).rejects.toThrow();
    expect(revoke).toHaveBeenCalled();
    expect(
      await db.select({ id: messages.id }).from(messages).where(eq(messages.userId, userId)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: agentOperations.id })
        .from(agentOperations)
        .where(eq(agentOperations.userId, userId)),
    ).toEqual([]);
  });
  it.each(['agent', 'member', 'collaborator', 'group', 'link', 'unrelated'])(
    'checks the approval against %s changes before dispatch',
    async (kind) => {
      if (kind === 'group' || kind === 'link') {
        await db.update(agents).set({ virtual: true }).where(eq(agents.id, agentId));
        await db.insert(chatGroups).values({ id: groupId, ...agent });
        await db
          .insert(chatGroupsAgents)
          .values({ agentId, chatGroupId: groupId, userId: owner, workspaceId });
        await db.insert(resourcePermissions).values({
          resourceType: 'agentGroup',
          resourceId: groupId,
          workspaceId,
          accessLevel: 'use',
        });
      }
      if (kind === 'collaborator' || kind === 'unrelated') {
        await db.insert(resourcePermissions).values({
          workspaceId,
          resourceId: agentId,
          resourceType: 'agent',
          userId: kind === 'collaborator' ? userId : owner,
          accessLevel: 'edit',
        });
      }
      const fixture = createTurnFixture({ db, deployment, userId, store, send });
      const { turnId, actionId, argsDigest } = await registerBrowserFixture(
        db,
        deployment,
        fixture,
      );
      const decision = await withLockedTurn(db, deployment, turnId, (turn) =>
        decide(turn, actionId, { commandId: 'approve', version: 1, decision: 'approve' }, userId),
      );
      await deliverDecision(db, deployment, decision.eventId!);
      const current = () => withLockedTurn(db, deployment, turnId, (turn) => readCurrentPlan(turn));
      await current();
      if (kind === 'member') {
        for (const deletedAt of [new Date(), null])
          await db.update(workspaceMembers).set({ deletedAt }).where(member);
      } else if (kind === 'link') {
        await db.delete(chatGroupsAgents).where(eq(chatGroupsAgents.agentId, agentId));
        await db
          .insert(chatGroupsAgents)
          .values({ agentId, chatGroupId: groupId, userId: owner, workspaceId });
      } else {
        const acl =
          kind === 'agent'
            ? grant
            : kind === 'group'
              ? eq(resourcePermissions.resourceId, groupId)
              : eq(resourcePermissions.userId, kind === 'collaborator' ? userId : owner);
        const restore = kind === 'collaborator' || kind === 'unrelated' ? 'edit' : 'use';
        for (const accessLevel of ['view', restore] as const)
          await db.update(resourcePermissions).set({ accessLevel }).where(acl);
      }
      const result = withLockedTurn(db, deployment, turnId, (turn) =>
        claim(
          turn,
          deployment,
          create(ClaimRequestSchema, {
            turnId,
            epoch: 1n,
            claimId: 'claim',
            actionId,
            version: 2n,
            executor: 'browser',
            target: 'reader',
            argsDigest,
          }),
          true,
        ),
      );
      if (kind === 'unrelated') await expect(result).resolves.toBeDefined();
      // The turn continues. This call is closed and was never dispatched.
      else
        await expect(result).resolves.toMatchObject({
          action: { status: 'expired', decisionContent: notices.changed },
          alreadyDispatched: true,
          grant: '',
        });
    },
  );
});

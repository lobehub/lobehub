// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { sessionGroups, users, workspaceMembers, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { agentRouter } from '../agent';
import { inboundWebhookRouter } from '../inboundWebhook';
import { sessionGroupRouter } from '../sessionGroup';
import { verifyRouter } from '../verify';

// The membership check resolves its connection through `getServerDB`, so the
// handlers run against a real migrated PGlite database: the workspace rows the
// guard authorizes are the same rows the models then read and write. A stubbed
// `getServerDB` would reproduce the exact failure this file guards against
// (`db.select is not a function`), not catch it.
vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: openTestDB } = await import('@/database/core/getTestDB');
  return { getServerDB: () => openTestDB() };
});

// The webhook router schedules a background sweep on every call; outside a
// request there is nothing to schedule.
vi.mock('@/server/services/inboundWebhook/sweep', () => ({
  scheduleInboundWebhookSweep: vi.fn(),
}));

const ownerId = 'content-owner';
const memberId = 'content-member';
const viewerId = 'content-viewer';
const outsiderId = 'content-outsider';

const workspaceId = 'ws-content-a';
const outsiderWorkspaceId = 'ws-content-b';

const userIds = [ownerId, memberId, viewerId, outsiderId];
const workspaceIds = [workspaceId, outsiderWorkspaceId];

// Opened once, outside the hooks: the first call runs every migration, which is
// longer than a Vitest hook timeout.
const serverDB: LobeChatDatabase = await getTestDB();

const cleanup = async () => {
  await serverDB.delete(sessionGroups).where(eq(sessionGroups.workspaceId, workspaceId));
  await serverDB
    .delete(workspaceMembers)
    .where(inArray(workspaceMembers.workspaceId, workspaceIds));
  await serverDB.delete(workspaces).where(inArray(workspaces.id, workspaceIds));
  await serverDB.delete(users).where(inArray(users.id, userIds));
};

beforeEach(async () => {
  await cleanup();

  await serverDB
    .insert(users)
    .values(userIds.map((id) => ({ email: `${id}@example.com`, id, username: id })));

  await serverDB.insert(workspaces).values([
    { id: workspaceId, name: 'Content A', primaryOwnerId: ownerId, slug: 'ws-content-a' },
    {
      id: outsiderWorkspaceId,
      name: 'Content B',
      primaryOwnerId: outsiderId,
      slug: 'ws-content-b',
    },
  ]);

  await serverDB.insert(workspaceMembers).values([
    { role: 'owner', userId: ownerId, workspaceId },
    { role: 'member', userId: memberId, workspaceId },
    { role: 'viewer', userId: viewerId, workspaceId },
    // Owns a DIFFERENT workspace and holds no row in this one.
    { role: 'owner', userId: outsiderId, workspaceId: outsiderWorkspaceId },
  ]);
});

const agentCaller = (ctx: Record<string, unknown>) => agentRouter.createCaller(ctx as never);
const sessionGroupCaller = (ctx: Record<string, unknown>) =>
  sessionGroupRouter.createCaller(ctx as never);
const verifyCaller = (ctx: Record<string, unknown>) => verifyRouter.createCaller(ctx as never);
const webhookCaller = (ctx: Record<string, unknown>) =>
  inboundWebhookRouter.createCaller(ctx as never);

const workspaceFolders = () =>
  serverDB.select().from(sessionGroups).where(eq(sessionGroups.workspaceId, workspaceId));

const missingWebhookId = '00000000-0000-4000-8000-000000000000';

describe('content routers treat X-Workspace-Id as a claim, not a credential', () => {
  it('refuses a read on the agent router to a non-member', async () => {
    await expect(
      agentCaller({ userId: outsiderId, workspaceId }).getAgentConfigById({
        agentId: 'some-agent',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });
  });

  it('exposes the refusal as a machine-readable code for the client', async () => {
    await expect(
      agentCaller({ userId: outsiderId, workspaceId }).getAgentConfigById({
        agentId: 'some-agent',
      }),
    ).rejects.toMatchObject({ cause: { data: { code: 'NOT_A_WORKSPACE_MEMBER' } } });
  });

  it('refuses a write on the sessionGroup router and leaves no row behind', async () => {
    await expect(
      sessionGroupCaller({ userId: outsiderId, workspaceId }).createSessionGroup({
        name: 'forged folder',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });

    await expect(workspaceFolders()).resolves.toEqual([]);
  });

  it('refuses before the router builds its services (verify is the heaviest chain)', async () => {
    // `verifyProcedure` constructs a dozen models and services in its middleware;
    // the refusal must land before that work, not after it.
    await expect(
      verifyCaller({ userId: outsiderId, workspaceId }).getCriteria({ ids: [] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });
  });
});

describe('a verified member keeps the workspace scope working', () => {
  it('serves a workspace read on the agent router', async () => {
    await expect(
      agentCaller({ userId: memberId, workspaceId }).getAgentConfigById({ agentId: 'missing' }),
    ).resolves.toBeNull();
  });

  it('writes a workspace row that carries the workspace id', async () => {
    const id = await sessionGroupCaller({ userId: memberId, workspaceId }).createSessionGroup({
      name: 'shared folder',
    });

    expect(typeof id).toBe('string');
    await expect(workspaceFolders()).resolves.toMatchObject([
      { id, name: 'shared folder', workspaceId },
    ]);
  });
});

describe('the compat write gate still refuses a viewer', () => {
  it('refuses a viewer write with the role-specific code', async () => {
    await expect(
      webhookCaller({ userId: viewerId, workspaceId }).delete({ id: missingWebhookId }),
    ).rejects.toMatchObject({
      cause: { data: { code: 'INSUFFICIENT_WORKSPACE_ROLE', requiredRole: 'member' } },
      code: 'FORBIDDEN',
    });
  });

  it('lets a member through the gate (the webhook lookup is what fails)', async () => {
    await expect(
      webhookCaller({ userId: memberId, workspaceId }).delete({ id: missingWebhookId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('personal scope is unchanged', () => {
  it('serves a request with no header on the personal path', async () => {
    await expect(
      agentCaller({ userId: memberId }).getAgentConfigById({ agentId: 'missing' }),
    ).resolves.toBeNull();
  });

  it('keeps a personal write out of any workspace', async () => {
    const id = await sessionGroupCaller({ userId: memberId }).createSessionGroup({
      name: 'personal folder',
    });

    const [row] = await serverDB.select().from(sessionGroups).where(eq(sessionGroups.id, id));
    expect(row).toMatchObject({ id, name: 'personal folder', workspaceId: null });
    await expect(workspaceFolders()).resolves.toEqual([]);
  });
});

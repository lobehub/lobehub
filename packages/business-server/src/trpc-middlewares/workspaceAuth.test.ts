// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { users, workspaceMembers, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';

import { requireWorkspaceRole, wsCompatProcedure, wsProcedure } from './workspaceAuth';

// The membership check resolves the server connection through `getServerDB`, so
// the test points that at the migrated PGlite instance and then exercises the
// real `workspace_members` query instead of a stubbed membership answer.
vi.mock('@/database/core/db-adaptor', async () => {
  const { getTestDB: openTestDB } = await import('@/database/core/getTestDB');
  return { getServerDB: () => openTestDB() };
});

/** Records that a handler body ran — a refused call must never reach one. */
const handled = vi.fn();

const scopeHandler = ({ ctx }: { ctx: { workspaceId?: string; workspaceRole?: string } }) => {
  handled();
  return { workspaceId: ctx.workspaceId, workspaceRole: ctx.workspaceRole };
};

const testRouter = router({
  /** The personal-compatible builder, before a router chains the check on it. */
  compat: wsCompatProcedure.query(scopeHandler),
  /** Strict builder: a workspace header is mandatory and verified. */
  strict: wsProcedure.query(scopeHandler),
  memberWrite: wsProcedure.use(requireWorkspaceRole('member')).mutation(() => {
    handled();
    return 'written' as const;
  }),
  adminRead: wsProcedure.use(requireWorkspaceRole('admin')).query(() => {
    handled();
    return 'admin-only' as const;
  }),
});

const ownerId = 'ws-auth-owner';
const memberId = 'ws-auth-member';
const viewerId = 'ws-auth-viewer';
const removedId = 'ws-auth-removed';
const outsiderId = 'ws-auth-outsider';
const coOwnerId = 'ws-auth-co-owner';

const workspaceId = 'ws-auth-a';
const otherWorkspaceId = 'ws-auth-b';

const userIds = [ownerId, memberId, viewerId, removedId, outsiderId, coOwnerId];
const workspaceIds = [workspaceId, otherWorkspaceId];

// Opened once, outside the hooks: the first call runs every migration, which is
// longer than a Vitest hook timeout.
const serverDB: LobeChatDatabase = await getTestDB();

const cleanup = async () => {
  await serverDB
    .delete(workspaceMembers)
    .where(inArray(workspaceMembers.workspaceId, workspaceIds));
  await serverDB.delete(workspaces).where(inArray(workspaces.id, workspaceIds));
  await serverDB.delete(users).where(inArray(users.id, userIds));
};

beforeEach(async () => {
  handled.mockClear();
  await cleanup();

  await serverDB
    .insert(users)
    .values(userIds.map((id) => ({ email: `${id}@example.com`, id, username: id })));

  await serverDB.insert(workspaces).values([
    { id: workspaceId, name: 'Workspace A', primaryOwnerId: ownerId, slug: 'ws-auth-a' },
    // `coOwnerId` carries a legacy 'owner' label while someone else owns the
    // workspace: it must resolve to `admin`, never `owner`.
    { id: otherWorkspaceId, name: 'Workspace B', primaryOwnerId: ownerId, slug: 'ws-auth-b' },
  ]);

  await serverDB.insert(workspaceMembers).values([
    { role: 'owner', userId: ownerId, workspaceId },
    { role: 'member', userId: memberId, workspaceId },
    { role: 'viewer', userId: viewerId, workspaceId },
    // Soft-deleted: a removed member must be refused exactly like an outsider.
    { deletedAt: new Date(), role: 'member', userId: removedId, workspaceId },
    { role: 'owner', userId: coOwnerId, workspaceId: otherWorkspaceId },
  ]);
});

const caller = (ctx: Record<string, unknown>) => testRouter.createCaller(ctx as never);

const scopeOf = (userId: string, targetWorkspaceId: string = workspaceId) =>
  caller({ userId, workspaceId: targetWorkspaceId }).strict();

const expectWorkspaceRefusal = async (promise: Promise<unknown>) => {
  await expect(promise).rejects.toMatchObject({
    code: 'FORBIDDEN',
    message: 'NOT_A_WORKSPACE_MEMBER',
  });
  expect(handled).not.toHaveBeenCalled();
};

describe('lobeWorkspaceAuth — personal scope', () => {
  it('leaves a request without X-Workspace-Id untouched', async () => {
    await expect(caller({ userId: memberId }).compat()).resolves.toEqual({
      workspaceId: undefined,
      workspaceRole: undefined,
    });
  });

  it('keeps "no header" a BAD_REQUEST on the strict builder, not a FORBIDDEN', async () => {
    await expect(caller({ userId: memberId }).strict()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'workspaceId is required',
    });
  });
});

describe('lobeWorkspaceAuth — verified membership', () => {
  it('accepts an active member and fills the role from workspace_members', async () => {
    await expect(scopeOf(memberId)).resolves.toEqual({ workspaceId, workspaceRole: 'member' });
  });

  it('accepts the owner as owner', async () => {
    await expect(scopeOf(ownerId)).resolves.toEqual({ workspaceId, workspaceRole: 'owner' });
  });

  it('accepts a viewer with the read-only role', async () => {
    await expect(scopeOf(viewerId)).resolves.toEqual({ workspaceId, workspaceRole: 'viewer' });
  });

  it('downgrades a legacy co-owner label to admin (owner is bound to primary_owner_id)', async () => {
    await expect(scopeOf(coOwnerId, otherWorkspaceId)).resolves.toEqual({
      workspaceId: otherWorkspaceId,
      workspaceRole: 'admin',
    });
  });

  it('refuses a non-member carrying somebody else’s workspace id', async () => {
    await expectWorkspaceRefusal(scopeOf(outsiderId));
  });

  it('refuses a member whose row was soft-deleted', async () => {
    await expectWorkspaceRefusal(scopeOf(removedId));
  });

  it('refuses a workspace that does not exist', async () => {
    await expectWorkspaceRefusal(scopeOf(ownerId, 'ws-auth-missing'));
  });

  it('refuses a workspace scope with no authenticated user', async () => {
    await expect(caller({ workspaceId }).strict()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(handled).not.toHaveBeenCalled();
  });

  it('exposes the refusal as a machine-readable code for the client', async () => {
    await expect(scopeOf(outsiderId)).rejects.toMatchObject({
      cause: { data: { code: 'NOT_A_WORKSPACE_MEMBER' } },
    });
  });
});

describe('lobeWorkspaceAuth — rollout boundary', () => {
  it('does not verify on the bare compat builder; the router chains the check itself', async () => {
    // Pinned on purpose: `wsCompatProcedure` alone still trusts the header (the
    // ~90 content-router suites drive workspace context through it). Every
    // surface that reads workspace device / workspace rows chains
    // `lobeWorkspaceAuth` on top — see `deviceProcedure` and the workspace
    // router. This test fails the day the compat builder starts verifying, which
    // is exactly when the boundary moves.
    await expect(caller({ userId: outsiderId, workspaceId }).compat()).resolves.toEqual({
      workspaceId,
      workspaceRole: undefined,
    });
  });
});

describe('requireWorkspaceRole — write boundary', () => {
  it('lets a member write', async () => {
    await expect(caller({ userId: memberId, workspaceId }).memberWrite()).resolves.toBe('written');
  });

  it('lets the owner write', async () => {
    await expect(caller({ userId: ownerId, workspaceId }).memberWrite()).resolves.toBe('written');
  });

  it('refuses a viewer write with a role-specific code', async () => {
    await expect(caller({ userId: viewerId, workspaceId }).memberWrite()).rejects.toMatchObject({
      cause: { data: { code: 'INSUFFICIENT_WORKSPACE_ROLE', requiredRole: 'member' } },
      code: 'FORBIDDEN',
    });
    expect(handled).not.toHaveBeenCalled();
  });

  it('gates admin procedures on admin or above', async () => {
    await expect(caller({ userId: ownerId, workspaceId }).adminRead()).resolves.toBe('admin-only');

    for (const userId of [memberId, viewerId]) {
      await expect(caller({ userId, workspaceId }).adminRead()).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(handled).toHaveBeenCalledOnce();
  });

  it('fails closed when a workspace role was never resolved', async () => {
    // A gate without membership in front of it must never fall through.
    const unguarded = router({
      write: wsCompatProcedure.use(requireWorkspaceRole('member')).mutation(() => 'written'),
    });

    await expect(
      unguarded.createCaller({ userId: memberId, workspaceId } as never).write(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });
  });
});

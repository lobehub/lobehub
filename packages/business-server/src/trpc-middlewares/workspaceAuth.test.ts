// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { users, workspaceMembers, workspaces } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { authedProcedure, router } from '@/libs/trpc/lambda';

import {
  lobeWorkspaceAuthOrPersonal,
  requireWorkspaceRole,
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
  wsProcedure,
} from './workspaceAuth';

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
  /** The personal-compatible builder every content router sits on. */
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
  /** The personal-compatible write gate content routers use (dashboard, verify, …). */
  scopedWrite: wsCompatProcedure.use(requireWorkspaceRoleWhenScoped('member')).mutation(() => {
    handled();
    return 'scoped-written' as const;
  }),
  /** Demoting variant used by `market.creds.*`. */
  demoting: authedProcedure.use(lobeWorkspaceAuthOrPersonal).query(scopeHandler),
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

describe('wsCompatProcedure — every content router verifies the header', () => {
  it('refuses a non-member carrying somebody else’s workspace id', async () => {
    await expectWorkspaceRefusal(caller({ userId: outsiderId, workspaceId }).compat());
  });

  it('refuses a member whose row was soft-deleted', async () => {
    await expectWorkspaceRefusal(caller({ userId: removedId, workspaceId }).compat());
  });

  it('hands the verified role to the compat builder', async () => {
    await expect(caller({ userId: viewerId, workspaceId }).compat()).resolves.toEqual({
      workspaceId,
      workspaceRole: 'viewer',
    });
  });

  it('leaves the personal path unchanged (no header, no workspace access)', async () => {
    await expect(caller({ userId: outsiderId }).compat()).resolves.toEqual({
      workspaceId: undefined,
      workspaceRole: undefined,
    });
  });
});

describe('requireWorkspaceRoleWhenScoped — the compat write gate', () => {
  it('lets a member write', async () => {
    await expect(caller({ userId: memberId, workspaceId }).scopedWrite()).resolves.toBe(
      'scoped-written',
    );
  });

  it('refuses a viewer write with a role-specific code', async () => {
    await expect(caller({ userId: viewerId, workspaceId }).scopedWrite()).rejects.toMatchObject({
      cause: { data: { code: 'INSUFFICIENT_WORKSPACE_ROLE', requiredRole: 'member' } },
      code: 'FORBIDDEN',
    });
  });

  it('keeps a personal write on the personal path', async () => {
    // No workspace header: there is no role to check and the caller's own data
    // is exactly what the procedure means.
    await expect(caller({ userId: viewerId }).scopedWrite()).resolves.toBe('scoped-written');
  });

  it('fails closed for a workspace scope whose role was never resolved', async () => {
    const unguarded = router({
      write: wsCompatProcedure
        .use((opts) => opts.next({ ctx: { workspaceRole: undefined } }))
        .use(requireWorkspaceRoleWhenScoped('member'))
        .mutation(() => 'written'),
    });

    await expect(
      unguarded.createCaller({ userId: memberId, workspaceId } as never).write(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });
  });
});

describe('lobeWorkspaceAuthOrPersonal — demotion, for market creds', () => {
  it('demotes a non-member to personal scope instead of refusing', async () => {
    await expect(caller({ userId: outsiderId, workspaceId }).demoting()).resolves.toEqual({
      workspaceId: undefined,
      workspaceRole: undefined,
    });
  });

  it('demotes a removed member too', async () => {
    await expect(caller({ userId: removedId, workspaceId }).demoting()).resolves.toEqual({
      workspaceId: undefined,
      workspaceRole: undefined,
    });
  });

  it('keeps a member in the workspace scope with the verified role', async () => {
    await expect(caller({ userId: memberId, workspaceId }).demoting()).resolves.toEqual({
      workspaceId,
      workspaceRole: 'member',
    });
  });

  it('leaves a personal request untouched', async () => {
    await expect(caller({ userId: memberId }).demoting()).resolves.toEqual({
      workspaceId: undefined,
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
    // A gate with no membership check in front of it must never fall through:
    // this is a procedure built straight on `authedProcedure` that forgot to
    // verify the header.
    const unguarded = router({
      write: authedProcedure.use(requireWorkspaceRole('member')).mutation(() => 'written'),
    });

    await expect(
      unguarded.createCaller({ userId: memberId, workspaceId } as never).write(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'NOT_A_WORKSPACE_MEMBER' });
  });
});

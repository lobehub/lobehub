import { TRPCError } from '@trpc/server';
import debug from 'debug';

import { getServerDB } from '@/database/core/db-adaptor';
import { getActiveWorkspaceMembershipRole } from '@/database/models/workspace';
import { authedProcedure } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';

const log = debug('lobe-server:workspace-auth');

export type WorkspaceRole = 'admin' | 'member' | 'owner' | 'viewer';

/** Built-in workspace roles, lowest to highest. Mirrors `workspace_members.role`. */
const WORKSPACE_ROLE_ORDER: readonly WorkspaceRole[] = ['viewer', 'member', 'admin', 'owner'];

const isWorkspaceRole = (role: string): role is WorkspaceRole =>
  (WORKSPACE_ROLE_ORDER as readonly string[]).includes(role);

/**
 * Whether `role` is at least `minRole`. Unknown roles never clear a gate, so a
 * row edited outside the app cannot widen access.
 */
const hasMinWorkspaceRole = (role: WorkspaceRole | undefined, minRole: WorkspaceRole): boolean => {
  if (!role) return false;
  return WORKSPACE_ROLE_ORDER.indexOf(role) >= WORKSPACE_ROLE_ORDER.indexOf(minRole);
};

/**
 * The caller named a workspace they are not an active member of. One refusal
 * covers "never joined", "already removed" and "no such workspace" on purpose:
 * the reply must not reveal whether that workspace (or its devices, members or
 * content) exists. `errorData.code` lets a client tell this apart from other
 * 403s and show "ask an owner to add you" instead of a generic failure.
 */
const notAWorkspaceMember = () =>
  new TRPCError({
    cause: { data: { code: 'NOT_A_WORKSPACE_MEMBER' } },
    code: 'FORBIDDEN',
    message: 'NOT_A_WORKSPACE_MEMBER',
  });

const insufficientWorkspaceRole = (role: WorkspaceRole, minRole: WorkspaceRole) =>
  new TRPCError({
    cause: { data: { code: 'INSUFFICIENT_WORKSPACE_ROLE', requiredRole: minRole, role } },
    code: 'FORBIDDEN',
    message: `Requires the ${minRole} workspace role or higher`,
  });

/**
 * Per-request memo of the membership lookup. One tRPC batch shares a single
 * context object, so the procedures in it resolve membership once between them
 * instead of issuing one `workspace_members` probe per procedure. Keyed by the
 * context object, so nothing outlives the request.
 */
const membershipByContext = new WeakMap<object, Promise<WorkspaceRole>>();

const resolveWorkspaceRole = async (ctx: object & { userId: string; workspaceId: string }) => {
  const cached = membershipByContext.get(ctx);
  if (cached) return cached;

  const pending = (async () => {
    const db = await getServerDB();
    const role = await getActiveWorkspaceMembershipRole(db, {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });

    if (!role) throw notAWorkspaceMember();
    if (!isWorkspaceRole(role)) {
      // `workspace_members.role` is written by this app only, so an unexpected
      // value means the row was edited by hand. Fail closed and say why.
      log('unrecognized workspace role %o for user %s in %s', role, ctx.userId, ctx.workspaceId);
      throw new TRPCError({
        cause: { data: { code: 'UNRECOGNIZED_WORKSPACE_ROLE' } },
        code: 'FORBIDDEN',
        message: 'UNRECOGNIZED_WORKSPACE_ROLE',
      });
    }

    return role;
  })();

  membershipByContext.set(ctx, pending);
  // Never memoize a rejection: a transient DB failure must not pin the rest of
  // the request (or a retried procedure in a batch) to a stale refusal.
  pending.catch(() => membershipByContext.delete(ctx));
  return pending;
};

/**
 * Turns the caller-supplied `X-Workspace-Id` header into a verified workspace
 * principal, or refuses the call.
 *
 * `X-Workspace-Id` is a *claim*, not a credential — `packages/trpc` copies it
 * straight off the request header and nothing proves the caller belongs to that
 * workspace. Every procedure that reads workspace-scoped rows chains this guard
 * (`deviceProcedure`, `wsProcedure`, `wsOwnerProcedure`, `wsAdminProcedure`, the
 * workspace router), and it:
 *
 * - leaves personal requests untouched (`ctx.workspaceId` unset), and
 * - for a workspace scope, reads `workspace_members` (`deleted_at IS NULL`) and
 *   either refuses with `FORBIDDEN` / `NOT_A_WORKSPACE_MEMBER` or re-emits the
 *   verified `workspaceId` together with the caller's `workspaceRole`.
 *
 * `workspaceRole` is what the downstream gates (`requireWorkspaceRole`,
 * `canEditWorkspaceDevice`, `assertWorkspaceRowManageable`, …) read, so filling
 * it here is not cosmetic: without it a legitimate member's write would be
 * indistinguishable from a viewer's and would be refused.
 *
 * Cloud replaces this module wholesale, so its own `cloudWorkspaceAuth` keeps
 * owning the cloud-only concerns (workspace slug, external contacts).
 */
export const lobeWorkspaceAuth = trpc.middleware(async (opts) => {
  const { ctx } = opts;
  const workspaceId = ctx.workspaceId ?? undefined;

  // Personal scope: there is no workspace to verify and the caller's own data
  // resolves under their user id exactly as before.
  if (!workspaceId) return opts.next();

  if (!ctx.userId) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
      message: 'Authentication required for workspace access',
    });
  }

  const workspaceRole = await resolveWorkspaceRole(
    ctx as object & { userId: string; workspaceId: string },
  );

  return opts.next({ ctx: { workspaceId, workspaceRole } });
});

/**
 * Role gate for workspace-scoped procedures. Personal requests pass through
 * untouched; a workspace request without a resolved role fails closed, which is
 * how a procedure that forgot `lobeWorkspaceAuth` surfaces instead of exposing
 * workspace data.
 */
const workspaceRoleGate = (minRole: WorkspaceRole) =>
  trpc.middleware(async (opts) => {
    const { ctx } = opts;
    if (!ctx.workspaceId) return opts.next();

    const role = ctx.workspaceRole;
    if (!role) throw notAWorkspaceMember();
    if (!hasMinWorkspaceRole(role, minRole)) throw insufficientWorkspaceRole(role, minRole);

    return opts.next();
  });

/**
 * At least `minRole` inside a workspace. `wsWritableProcedure` uses
 * `requireWorkspaceRole('member')` so a read-only viewer cannot mutate the
 * shared pool.
 */
export const requireWorkspaceRole = (minRole: WorkspaceRole) => workspaceRoleGate(minRole);

/**
 * Same gate for procedures that also serve personal scope.
 *
 * Still a pass-through: every consumer of this guard is built on
 * `wsCompatProcedure`, whose workspace scope is not membership-verified yet (see
 * the note there), so `ctx.workspaceRole` is generally absent and enforcing here
 * would refuse legitimate members. It starts enforcing for free once the compat
 * builder verifies — do not read it as "viewer writes are allowed".
 */
export const requireWorkspaceRoleWhenScoped = (_minRole: WorkspaceRole) =>
  trpc.middleware(async (opts) => opts.next());

/**
 * The cloud workspace-auth seam.
 *
 * Cloud replaces this module and keeps its own implementation here: it verifies
 * membership and *demotes* a refused request to personal scope (see
 * `market/creds.ts`, which relies on that demotion).
 *
 * In a self-hosted deployment there is no cloud auth layer behind this stub, so
 * it stays a pass-through — a procedure that must not accept an unverified
 * workspace uses `lobeWorkspaceAuth` instead, which refuses instead of
 * demoting.
 */
export const cloudWorkspaceAuth = trpc.middleware(async (opts) =>
  opts.next({
    ctx: {
      workspaceSlug: undefined as string | undefined,
    },
  }),
);

const requireWorkspaceId = trpc.middleware(async ({ ctx, next }) => {
  if (!ctx.workspaceId) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'workspaceId is required' });
  }
  return next({ ctx: { workspaceId: ctx.workspaceId } });
});

/**
 * A procedure that only exists inside a workspace. A missing header stays a
 * `BAD_REQUEST` (the caller never named a workspace); a named workspace the
 * caller is not a member of is a `FORBIDDEN`.
 */
export const wsProcedure = authedProcedure.use(requireWorkspaceId).use(lobeWorkspaceAuth);

export const wsMemberProcedure = authedProcedure;

export const wsOwnerProcedure = authedProcedure
  .use(requireWorkspaceId)
  .use(lobeWorkspaceAuth)
  .use(requireWorkspaceRole('owner'));

export const wsAdminProcedure = authedProcedure
  .use(requireWorkspaceId)
  .use(lobeWorkspaceAuth)
  .use(requireWorkspaceRole('admin'));

/**
 * Workspace-aware, personal-compatible: every content router that also serves
 * personal scope is built on this. With `X-Workspace-Id` the procedure runs in
 * a workspace scope; without it the personal path is unchanged.
 *
 * This builder does NOT verify membership yet: it keeps the cloud seam's
 * pass-through so the ~90 router test suites that drive workspace context
 * through `createCaller` keep their meaning. Procedures that read workspace
 * *device* data or workspace records — the surfaces where an unverified header
 * leaks another tenant's rows — chain `lobeWorkspaceAuth` explicitly
 * (`deviceProcedure`, `wsProcedure`, the workspace router). Extending the check
 * to the whole compat builder is tracked as follow-up T-162.
 */
export const wsCompatProcedure = authedProcedure.use(cloudWorkspaceAuth);

/**
 * `cloudWorkspaceAuth` for the only routers an external contact of a workspace may reach: the
 * address book and Channels. Cloud admits a non-member paired with a member of the requested
 * workspace there, with `isExternalContact` and no role; every other router keeps treating them
 * as personal. Outside Cloud nobody is an external contact, so a workspace header here is held to
 * the same membership rule as everywhere else.
 */
export const externalContactWorkspaceAuth = trpc.middleware(async (opts) =>
  opts.next({
    ctx: {
      isExternalContact: false as boolean,
      workspaceSlug: undefined as string | undefined,
    },
  }),
);

export const wsExternalCompatProcedure = authedProcedure
  .use(externalContactWorkspaceAuth)
  .use(lobeWorkspaceAuth);

/**
 * Refuses a workspace's external contact. Routers on `wsExternalCompatProcedure` put it on every
 * procedure except the few an external contact needs, so a new procedure is closed to them until
 * someone opens it on purpose.
 */
export const denyExternalContact = trpc.middleware(async ({ ctx, next }) => {
  if ((ctx as { isExternalContact?: boolean }).isExternalContact)
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Not available to external contacts' });
  return next();
});

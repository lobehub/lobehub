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

/** One membership lookup: the active role, or `null` for "holds no active row". */
type MembershipLookup = Promise<WorkspaceRole | null>;

/**
 * Per-request memo of the membership lookup.
 *
 * Every content router runs this guard, and one tRPC batch puts several of
 * their procedures on a single request, so a per-procedure lookup would mean one
 * `workspace_members` probe per procedure — a page render that touches ten
 * routers would pay ten identical queries. tRPC hands each middleware a fresh
 * context object (`callRecursive` shallow-merges `next({ ctx })`), so the memo
 * cannot be keyed on the context: it is keyed on the request-scoped
 * `resHeaders` instance the whole batch shares, with the context object itself
 * as the fallback for `createCaller` contexts (tests, internal server calls).
 * Either way nothing outlives the request.
 */
const membershipByRequest = new WeakMap<object, Map<string, MembershipLookup>>();

interface WorkspacePrincipal {
  resHeaders?: Headers;
  userId: string;
  workspaceId: string;
}

const lookupWorkspaceRole = (ctx: WorkspacePrincipal): MembershipLookup => {
  const requestScope: object = ctx.resHeaders ?? ctx;

  let byPrincipal = membershipByRequest.get(requestScope);
  if (!byPrincipal) {
    byPrincipal = new Map();
    membershipByRequest.set(requestScope, byPrincipal);
  }

  const principal = `${ctx.userId}\u0000${ctx.workspaceId}`;
  const cached = byPrincipal.get(principal);
  if (cached) return cached;

  const pending = (async () => {
    const db = await getServerDB();
    const role = await getActiveWorkspaceMembershipRole(db, {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    });

    // `null` is an answer — "no active row" — not a failure. The refusing guard
    // turns it into `NOT_A_WORKSPACE_MEMBER`, the demoting one into personal
    // scope, so the lookup itself stays neutral about which refusal applies.
    if (role === null || role === undefined) return null;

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

  byPrincipal.set(principal, pending);
  // Never memoize a failure: a transient DB error must not pin the rest of the
  // request (or a retried procedure in a batch) to a stale answer.
  pending.catch(() => byPrincipal.delete(principal));
  return pending;
};

/** The verified role, or the `NOT_A_WORKSPACE_MEMBER` refusal. */
const requireVerifiedWorkspaceRole = async (ctx: WorkspacePrincipal) => {
  const workspaceRole = await lookupWorkspaceRole(ctx);
  if (!workspaceRole) throw notAWorkspaceMember();
  return workspaceRole;
};

/**
 * Turns the caller-supplied `X-Workspace-Id` header into a verified workspace
 * principal, or refuses the call.
 *
 * `X-Workspace-Id` is a *claim*, not a credential — `packages/trpc` copies it
 * straight off the request header and nothing proves the caller belongs to that
 * workspace. Every procedure that reads workspace-scoped rows runs this guard —
 * directly (`wsProcedure`, `wsOwnerProcedure`, `wsAdminProcedure`,
 * `wsExternalCompatProcedure`) or through a builder that chains it
 * (`wsCompatProcedure`, and therefore `deviceProcedure` and every content
 * router) — and it:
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

  const workspaceRole = await requireVerifiedWorkspaceRole(
    ctx as WorkspacePrincipal & { userId: string; workspaceId: string },
  );

  return opts.next({ ctx: { workspaceId, workspaceRole } });
});

/**
 * The same verification, but a refused caller is *demoted* to personal scope
 * instead of refused.
 *
 * Only for a surface where a workspace scope is an improvement rather than an
 * authorization: `market.creds.*` targets the credential's workspace
 * organization when there is one and the user's personal organization
 * otherwise, and Cloud's `cloudWorkspaceAuth` documents exactly this
 * demotion. Everywhere else — anything that reads or writes workspace data —
 * a refusal must stay a refusal, because demoting would quietly serve the
 * caller's own rows from a forged header and hide the failure.
 *
 * A failed lookup is NOT a demotion: a DB error propagates, since silently
 * rerouting a workspace-scoped write into personal scope is worse than failing
 * the call.
 */
export const lobeWorkspaceAuthOrPersonal = trpc.middleware(async (opts) => {
  const { ctx } = opts;
  const workspaceId = ctx.workspaceId ?? undefined;

  if (!workspaceId) return opts.next();

  if (!ctx.userId) {
    log('demoting workspace %s to personal scope: no authenticated user', workspaceId);
    return opts.next({ ctx: { workspaceId: undefined, workspaceRole: undefined } });
  }

  const workspaceRole = await lookupWorkspaceRole(
    ctx as WorkspacePrincipal & { userId: string; workspaceId: string },
  );

  if (!workspaceRole) {
    log(
      'demoting workspace %s to personal scope: user %s holds no active membership',
      workspaceId,
      ctx.userId,
    );
    return opts.next({ ctx: { workspaceId: undefined, workspaceRole: undefined } });
  }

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
 * The same gate for procedures that also serve personal scope.
 *
 * Identical to `requireWorkspaceRole`: `workspaceRoleGate` already lets a
 * personal request (no `ctx.workspaceId`) through untouched. It used to be a
 * pass-through while its consumers hung off an unverified `wsCompatProcedure`;
 * that builder now verifies, so every consumer reaches this gate with a real
 * `ctx.workspaceRole` and a viewer's write is refused instead of silently
 * applying.
 */
export const requireWorkspaceRoleWhenScoped = (minRole: WorkspaceRole) =>
  workspaceRoleGate(minRole);

/**
 * The cloud workspace-auth seam.
 *
 * Cloud replaces this module and keeps its own implementation here: it verifies
 * membership and *demotes* a refused request to personal scope.
 *
 * In a self-hosted deployment there is no cloud auth layer behind this stub, so
 * it stays a pass-through and only supplies the cloud-shaped `workspaceSlug`.
 * The verification lives next to it in `lobeWorkspaceAuth` — which refuses — and
 * in `lobeWorkspaceAuthOrPersonal` — which demotes, the one contract
 * `market/creds.ts` needs.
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
 * This builder verifies membership: with a workspace header the caller must hold
 * an active `workspace_members` row, and the verified role is handed to the
 * procedure as `ctx.workspaceRole`. Every content router (agent, file, topic,
 * session, sandboxStorage, dashboard, aiModel, …) is built on it, so a forged
 * `X-Workspace-Id` is refused with `FORBIDDEN` / `NOT_A_WORKSPACE_MEMBER` before
 * any model is constructed — no workspace rows are read for a caller who is not
 * in that workspace.
 *
 * Chain order matters: the cloud seam runs first for the context shape Cloud
 * expects (`workspaceSlug`), then the self-hosted verification decides. It is
 * `lobeWorkspaceAuth` and not the demoting variant on purpose — a content
 * router must not silently fall back to personal scope when the workspace it was
 * asked for is not the caller's.
 */
export const wsCompatProcedure = authedProcedure.use(cloudWorkspaceAuth).use(lobeWorkspaceAuth);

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

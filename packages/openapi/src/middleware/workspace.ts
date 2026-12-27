import debug from 'debug';
import { and, eq, isNull } from 'drizzle-orm';
import type { Context, Next } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { canUseWorkspaceApiKeys } from '@/business/server/workspaceApiKey';
import { getServerDB } from '@/database/core/db-adaptor';
import { workspaceMembers, workspaces } from '@/database/schemas';

import { ApiException } from '../common/errors';

const log = debug('lobe-hono:workspace-middleware');

export const OPENAPI_WORKSPACE_HEADER = 'X-Workspace-Id';

/**
 * API keys and client_credentials tokens belong to one workspace (or to the
 * personal space) and act there only; a user's session or OAuth sign-in picks
 * the workspace per request.
 */
export const isWorkspaceBoundCredential = (c: Context) =>
  c.get('authType') === 'apikey' || c.get('authType') === 'oauth_client';

const resolveWorkspaceId = (c: Context): string | undefined => {
  const requestedWorkspaceId = c.req.header(OPENAPI_WORKSPACE_HEADER)?.trim() || undefined;

  if (!isWorkspaceBoundCredential(c)) return requestedWorkspaceId;

  const apiKeyWorkspaceId = c.get('apiKeyWorkspaceId') as string | null | undefined;

  const credential = c.get('authType') === 'apikey' ? 'API Key' : 'OAuth app';

  if (!apiKeyWorkspaceId) {
    if (requestedWorkspaceId) {
      throw new ApiException(
        403,
        'workspace_mismatch',
        `Personal ${credential} cannot access workspace data`,
      );
    }

    return;
  }

  if (requestedWorkspaceId && requestedWorkspaceId !== apiKeyWorkspaceId) {
    throw new ApiException(
      403,
      'workspace_mismatch',
      `Workspace ${credential} cannot access a different workspace`,
    );
  }

  return apiKeyWorkspaceId;
};

/**
 * Built-in workspace roles, lowest to highest. `workspace_members.role` is the
 * single source of truth, so ordering here is the whole role model.
 */
const WORKSPACE_ROLE_ORDER = ['viewer', 'member', 'admin', 'owner'];

const hasMinWorkspaceRole = (role: string | undefined, minRole: string) =>
  !!role && WORKSPACE_ROLE_ORDER.indexOf(role) >= WORKSPACE_ROLE_ORDER.indexOf(minRole);

/**
 * Require at least `minRole` for workspace-scoped requests; personal requests
 * pass through untouched.
 *
 * `workspaceAuthMiddleware` only checks membership, not role, so without this
 * a member of any role could reach routes whose
 * models use a workspace-wide (not row-owner) predicate. Mirrors the tRPC
 * `requireWorkspaceRoleWhenScoped` guard so both transports gate identically.
 */
export const requireWorkspaceRoleWhenScoped =
  (minRole: 'admin' | 'owner') => async (c: Context, next: Next) => {
    if (!c.get('workspaceId')) return next();

    if (!hasMinWorkspaceRole(c.get('workspaceRole'), minRole)) {
      throw new HTTPException(403, { message: `Requires ${minRole} role or higher` });
    }

    return next();
  };

/**
 * The user's role in `workspaceId`: 404 for a workspace that does not exist, `workspace_mismatch`
 * for one they are not a member of.
 */
export const requireWorkspaceMember = async (userId: string, workspaceId: string) => {
  const serverDB = await getServerDB();
  const workspace = await serverDB.query.workspaces.findFirst({
    columns: { id: true },
    where: eq(workspaces.id, workspaceId),
  });

  if (!workspace) {
    throw new HTTPException(404, {
      message: 'Workspace not found',
    });
  }

  const membership = await serverDB.query.workspaceMembers.findFirst({
    columns: { role: true },
    where: and(
      eq(workspaceMembers.workspaceId, workspaceId),
      eq(workspaceMembers.userId, userId),
      isNull(workspaceMembers.deletedAt),
    ),
  });

  if (!membership) {
    log('Workspace membership check failed for user %s workspace %s', userId, workspaceId);
    throw new ApiException(403, 'workspace_mismatch', 'Not a member of this workspace');
  }

  return membership.role;
};

/** Check the caller's membership and pin the workspace on the context. */
const bindWorkspace = async (c: Context, workspaceId: string) => {
  const userId = c.get('userId');
  if (!userId) {
    throw new HTTPException(401, {
      message: 'Authentication required for workspace access',
    });
  }

  const role = await requireWorkspaceMember(userId, workspaceId);

  if (isWorkspaceBoundCredential(c) && !(await canUseWorkspaceApiKeys(workspaceId))) {
    throw new HTTPException(403, {
      message: 'Workspace API Key access is not available',
    });
  }

  c.set('workspaceId', workspaceId);
  c.set('workspaceRole', role);
};

export const workspaceAuthMiddleware = async (c: Context, next: Next) => {
  const workspaceId = resolveWorkspaceId(c);

  if (!workspaceId) {
    c.set('workspaceId', undefined);
    c.set('workspaceRole', undefined);
    return next();
  }

  await bindWorkspace(c, workspaceId);
  return next();
};

/**
 * For `/workspaces/{id}/…` routes, where the path names the workspace: the
 * path id becomes the request's workspace context. It must agree with
 * whatever `workspaceAuthMiddleware` already resolved — a workspace-bound key
 * or an `X-Workspace-Id` header naming another workspace is a
 * `workspace_mismatch`, and a personal API key or personal OAuth machine token
 * cannot reach workspace data at all, exactly as with the header.
 */
export const workspaceFromPath =
  (param: string = 'id') =>
  async (c: Context, next: Next) => {
    const pathWorkspaceId = c.req.param(param);
    if (!pathWorkspaceId) return next();

    const current = c.get('workspaceId') as string | undefined;
    if (current) {
      if (current !== pathWorkspaceId) {
        throw new ApiException(
          403,
          'workspace_mismatch',
          'The workspace in the path does not match the request workspace',
        );
      }
      return next();
    }

    // No workspace resolved, so a workspace-bound credential here is a personal
    // one (a workspace-bound one would have resolved its workspace above).
    if (isWorkspaceBoundCredential(c)) {
      const credential = c.get('authType') === 'apikey' ? 'API Key' : 'OAuth app';
      throw new ApiException(
        403,
        'workspace_mismatch',
        `Personal ${credential} cannot access workspace data`,
      );
    }

    await bindWorkspace(c, pathWorkspaceId);
    return next();
  };

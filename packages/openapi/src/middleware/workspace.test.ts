import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { errorInitFromException, renderApiError } from '../common/errors';
import {
  OPENAPI_WORKSPACE_HEADER,
  requireWorkspaceRoleWhenScoped,
  workspaceAuthMiddleware,
  workspaceFromPath,
} from './workspace';

interface TestHonoEnv {
  Variables: {
    apiKeyWorkspaceId: string | null | undefined;
    authType: string | null;
    userId: string | null;
    workspaceId: string | undefined;
    workspaceRole: string | undefined;
  };
}

const {
  mockCanUseWorkspaceApiKeys,
  mockGetServerDB,
  mockWorkspaceMembersFindFirst,
  mockWorkspacesFindFirst,
} = vi.hoisted(() => ({
  mockCanUseWorkspaceApiKeys: vi.fn(),
  mockGetServerDB: vi.fn(),
  mockWorkspaceMembersFindFirst: vi.fn(),
  mockWorkspacesFindFirst: vi.fn(),
}));

vi.mock('@/business/server/workspaceApiKey', () => ({
  canUseWorkspaceApiKeys: mockCanUseWorkspaceApiKeys,
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: mockGetServerDB,
}));

vi.mock('@/database/schemas', () => ({
  workspaceMembers: {
    deletedAt: 'workspaceMembers.deletedAt',
    userId: 'workspaceMembers.userId',
    workspaceId: 'workspaceMembers.workspaceId',
  },
  workspaces: {
    id: 'workspaces.id',
  },
}));

interface TestAuthContext {
  apiKeyWorkspaceId?: string | null;
  authType?: string | null;
  userId?: string | null;
}

const createApp = ({
  apiKeyWorkspaceId,
  authType = 'oidc',
  userId = 'user-1',
}: TestAuthContext = {}) => {
  const app = new Hono<TestHonoEnv>();

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();

    return c.text(error.message, 500);
  });

  app.use('*', async (c, next) => {
    c.set('apiKeyWorkspaceId', apiKeyWorkspaceId);
    c.set('authType', authType);
    c.set('userId', userId);
    await next();
  });
  app.use('*', workspaceAuthMiddleware);
  app.get('/workspace', (c) =>
    c.json({
      workspaceId: c.get('workspaceId') ?? null,
      workspaceRole: c.get('workspaceRole') ?? null,
    }),
  );

  return app;
};

describe('OpenAPI workspace middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCanUseWorkspaceApiKeys.mockResolvedValue(true);

    mockGetServerDB.mockResolvedValue({
      query: {
        workspaceMembers: {
          findFirst: mockWorkspaceMembersFindFirst,
        },
        workspaces: {
          findFirst: mockWorkspacesFindFirst,
        },
      },
    });
    mockWorkspacesFindFirst.mockResolvedValue({ id: 'workspace-1' });
    mockWorkspaceMembersFindFirst.mockResolvedValue({ role: 'admin' });
  });

  it('continues in personal context when the workspace header is absent', async () => {
    const app = createApp();

    const response = await app.request('/workspace');

    await expect(response.json()).resolves.toEqual({
      workspaceId: null,
      workspaceRole: null,
    });
    expect(response.status).toBe(200);
    expect(mockGetServerDB).not.toHaveBeenCalled();
  });

  it('rejects workspace access when the request is unauthenticated', async () => {
    const app = createApp({ userId: null });

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-1' },
    });

    expect(response.status).toBe(401);
    expect(mockGetServerDB).not.toHaveBeenCalled();
  });

  it('rejects an unknown workspace', async () => {
    const app = createApp();
    mockWorkspacesFindFirst.mockResolvedValueOnce(undefined);

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-missing' },
    });

    expect(response.status).toBe(404);
    expect(mockWorkspaceMembersFindFirst).not.toHaveBeenCalled();
  });

  it('rejects workspace access when the user is not a member', async () => {
    const app = createApp();
    mockWorkspaceMembersFindFirst.mockResolvedValueOnce(undefined);

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-1' },
    });

    expect(response.status).toBe(403);
  });

  it('sets workspace context when the user is a workspace member', async () => {
    const app = createApp();

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: ' workspace-1 ' },
    });

    await expect(response.json()).resolves.toEqual({
      workspaceId: 'workspace-1',
      workspaceRole: 'admin',
    });
    expect(response.status).toBe(200);
    expect(mockWorkspacesFindFirst).toHaveBeenCalledTimes(1);
    expect(mockWorkspaceMembersFindFirst).toHaveBeenCalledTimes(1);
  });

  it('keeps a personal API Key in personal context when the workspace header is absent', async () => {
    const app = createApp({ apiKeyWorkspaceId: null, authType: 'apikey' });

    const response = await app.request('/workspace');

    await expect(response.json()).resolves.toEqual({
      workspaceId: null,
      workspaceRole: null,
    });
    expect(response.status).toBe(200);
    expect(mockGetServerDB).not.toHaveBeenCalled();
  });

  it('rejects workspace access through a personal API Key', async () => {
    const app = createApp({ apiKeyWorkspaceId: null, authType: 'apikey' });

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-1' },
    });

    expect(response.status).toBe(403);
    expect(mockGetServerDB).not.toHaveBeenCalled();
  });

  it('automatically enters the workspace bound to a workspace API Key', async () => {
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });

    const response = await app.request('/workspace');

    await expect(response.json()).resolves.toEqual({
      workspaceId: 'workspace-1',
      workspaceRole: 'admin',
    });
    expect(response.status).toBe(200);
    expect(mockWorkspacesFindFirst).toHaveBeenCalledTimes(1);
    expect(mockWorkspaceMembersFindFirst).toHaveBeenCalledTimes(1);
  });

  it('accepts a matching workspace header for a workspace API Key', async () => {
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-1' },
    });

    await expect(response.json()).resolves.toEqual({
      workspaceId: 'workspace-1',
      workspaceRole: 'admin',
    });
    expect(response.status).toBe(200);
  });

  it('keeps a workspace API Key active after its issuer becomes a member', async () => {
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });
    mockWorkspaceMembersFindFirst.mockResolvedValueOnce({ role: 'member' });

    const response = await app.request('/workspace');

    await expect(response.json()).resolves.toEqual({
      workspaceId: 'workspace-1',
      workspaceRole: 'member',
    });
    expect(response.status).toBe(200);
  });

  it('rejects a different workspace header for a workspace API Key', async () => {
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });

    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: 'workspace-2' },
    });

    expect(response.status).toBe(403);
    expect(mockGetServerDB).not.toHaveBeenCalled();
  });

  it('rejects a workspace API Key when workspace access is unavailable', async () => {
    mockCanUseWorkspaceApiKeys.mockResolvedValueOnce(false);
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });

    const response = await app.request('/workspace');

    expect(response.status).toBe(403);
    expect(mockCanUseWorkspaceApiKeys).toHaveBeenCalledWith('workspace-1');
  });

  it('gates on membership.role alone — stale RBAC rows have no effect', async () => {
    // membership.role is the single source of truth: an Admin
    // membership passes regardless of whatever legacy rbac_user_roles claim.
    mockWorkspaceMembersFindFirst.mockResolvedValueOnce({ role: 'admin' });
    const app = createApp({ apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' });

    const response = await app.request('/workspace');

    expect(response.status).toBe(200);
    expect(mockCanUseWorkspaceApiKeys).toHaveBeenCalledWith('workspace-1');
  });

  // `workspaceAuthMiddleware` only admin-gates `apikey` auth, so an OIDC/session
  // member previously reached routes whose model predicate is workspace-wide.
  describe('requireWorkspaceRoleWhenScoped', () => {
    const roleApp = (role: string | undefined, workspaceId: string | undefined) => {
      const app = new Hono<TestHonoEnv>();
      app.use('*', async (c, next) => {
        c.set('workspaceId', workspaceId);
        c.set('workspaceRole', role);
        return next();
      });
      app.get('/guarded', requireWorkspaceRoleWhenScoped('admin'), (c) => c.json({ ok: true }));
      app.onError((error) =>
        error instanceof HTTPException ? error.getResponse() : new Response(null, { status: 500 }),
      );
      return app;
    };

    it.each(['member', 'viewer', undefined])(
      'rejects an OIDC workspace request from role %s',
      async (role) => {
        expect((await roleApp(role, 'workspace-1').request('/guarded')).status).toBe(403);
      },
    );

    it.each(['admin', 'owner'])('allows role %s', async (role) => {
      expect((await roleApp(role, 'workspace-1').request('/guarded')).status).toBe(200);
    });

    it('passes through personal (non-workspace) requests', async () => {
      expect((await roleApp(undefined, undefined).request('/guarded')).status).toBe(200);
    });
  });
});

describe('OpenAPI workspace middleware error codes', () => {
  beforeEach(() => {
    mockCanUseWorkspaceApiKeys.mockResolvedValue(true);
    mockGetServerDB.mockResolvedValue({
      query: {
        workspaceMembers: { findFirst: mockWorkspaceMembersFindFirst },
        workspaces: { findFirst: mockWorkspacesFindFirst },
      },
    });
    mockWorkspacesFindFirst.mockResolvedValue({ id: 'workspace-1' });
    mockWorkspaceMembersFindFirst.mockResolvedValue(null);
  });

  const codeOf = async (context: TestAuthContext, workspaceId: string) => {
    const app = createApp(context);
    app.onError((error, c) =>
      error instanceof HTTPException
        ? renderApiError(c, errorInitFromException(error))
        : c.text(error.message, 500),
    );
    const response = await app.request('/workspace', {
      headers: { [OPENAPI_WORKSPACE_HEADER]: workspaceId },
    });
    expect(response.status).toBe(403);
    return ((await response.json()) as { code: string }).code;
  };

  it.each([
    [
      'a personal API Key sends a workspace header',
      { apiKeyWorkspaceId: null, authType: 'apikey' },
    ],
    [
      'a workspace API Key targets another workspace',
      { apiKeyWorkspaceId: 'workspace-2', authType: 'apikey' },
    ],
    ['the caller is not a member', { authType: 'oidc' }],
  ])('answers workspace_mismatch when %s', async (_, context) => {
    expect(await codeOf(context as TestAuthContext, 'workspace-1')).toBe('workspace_mismatch');
  });
});

describe('workspaceFromPath', () => {
  beforeEach(() => {
    mockCanUseWorkspaceApiKeys.mockResolvedValue(true);
    mockGetServerDB.mockResolvedValue({
      query: {
        workspaceMembers: { findFirst: mockWorkspaceMembersFindFirst },
        workspaces: { findFirst: mockWorkspacesFindFirst },
      },
    });
    mockWorkspacesFindFirst.mockResolvedValue({ id: 'workspace-1' });
    mockWorkspaceMembersFindFirst.mockResolvedValue({ role: 'admin' });
  });

  const pathApp = (context: TestAuthContext) => {
    const app = new Hono<TestHonoEnv>();
    app.onError((error, c) =>
      error instanceof HTTPException
        ? renderApiError(c, errorInitFromException(error))
        : c.text(error.message, 500),
    );
    app.use('*', async (c, next) => {
      c.set('apiKeyWorkspaceId', context.apiKeyWorkspaceId);
      c.set('authType', context.authType ?? 'oidc');
      c.set('userId', context.userId ?? 'user-1');
      await next();
    });
    app.use('*', workspaceAuthMiddleware);
    app.get('/workspaces/:id', workspaceFromPath(), (c) =>
      c.json({ workspaceId: c.get('workspaceId'), workspaceRole: c.get('workspaceRole') }),
    );
    return app;
  };

  it.each([
    ['a personal API Key', { apiKeyWorkspaceId: null, authType: 'apikey' }],
    ['a personal OAuth machine token', { apiKeyWorkspaceId: null, authType: 'oauth_client' }],
  ])('keeps %s out of a workspace named only in the path', async (_, context) => {
    const response = await pathApp(context).request('/workspaces/workspace-1');

    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('workspace_mismatch');
    expect(mockWorkspaceMembersFindFirst).not.toHaveBeenCalled();
  });

  it.each([
    ['a workspace API Key', { apiKeyWorkspaceId: 'workspace-1', authType: 'apikey' }],
    [
      'a workspace OAuth machine token',
      { apiKeyWorkspaceId: 'workspace-1', authType: 'oauth_client' },
    ],
    ['a user sign-in', { authType: 'oidc' }],
  ])('lets %s reach its own workspace by path', async (_, context) => {
    const response = await pathApp(context).request('/workspaces/workspace-1');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ workspaceId: 'workspace-1', workspaceRole: 'admin' });
  });

  it('refuses a workspace OAuth machine token naming another workspace in the path', async () => {
    const response = await pathApp({
      apiKeyWorkspaceId: 'workspace-2',
      authType: 'oauth_client',
    }).request('/workspaces/workspace-1');

    expect(response.status).toBe(403);
    expect(((await response.json()) as { code: string }).code).toBe('workspace_mismatch');
  });
});

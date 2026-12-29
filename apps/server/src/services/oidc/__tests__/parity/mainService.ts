import type { AddressInfo } from 'node:net';

import { parse } from 'cookie';
import { Hono } from 'hono';
import { vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { RouteModule } from '@/server/router-hono/fileRoutes';
import { createStandaloneServer } from '@/server/router-hono/standaloneServer';
import * as requestScopeModule from '@/server/utils/requestScope';

import { type Browser, USER_COOKIE } from './browser';

const getSession = async ({ headers }: { headers: Headers }) => {
  const id = parse(headers.get('cookie') ?? '')[USER_COOKIE];
  return id ? { session: { createdAt: new Date() }, user: { id } } : null;
};

const routeModules = {
  ...import.meta.glob('../../../../routeHandlers/oauth/**/route.ts'),
  ...import.meta.glob('../../../../routeHandlers/oidc/**/route.ts'),
  ...import.meta.glob('../../../../routeHandlers/well-known/**/route.ts'),
} as Record<string, () => Promise<RouteModule>>;

const listen = async (it: Hono) => {
  const { close, listen, server } = createStandaloneServer(it, {
    host: '127.0.0.1',
    keepAliveTimeoutMs: 5000,
    logger: { error: console.error, info: () => {} },
    port: 0,
    shutdownTimeoutMs: 5000,
  });
  await listen();
  return { close, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
};

/** The port for the OIDC service, whose calls `answer` gets. It opens before the main service runs. */
export const openInternalPort = async () => {
  const port = {
    answer: (_: Request): Promise<Response> | Response => new Response(null, { status: 503 }),
  };
  const calls = new Hono().all('*', (c) => port.answer(c.req.raw));
  return Object.assign(port, await listen(calls));
};

/**
 * Starts the main service's OAuth routes over HTTP, behind the real sign-in gate. Each call loads
 * its own copy of the modules, so two services with different settings can run side by side.
 */
export const startMainService = async (
  db: LobeChatDatabase,
  env: Record<string, string | undefined>,
  internalPort?: Awaited<ReturnType<typeof openInternalPort>>,
) => {
  vi.resetModules();
  vi.doMock('@/database/core/web-server', () => ({
    getDBInstance: () => db,
    getServerDB: async () => db,
    getServerDBInstance: () => db,
  }));
  vi.unstubAllEnvs(); // A service that was started before has other settings.
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);

  // Some modules are loaded by a request, when the copy of this service is gone.
  vi.doMock('@/server/utils/requestScope', () => requestScopeModule);
  vi.doMock('@/auth', () => ({ auth: { api: { getSession } } }));

  const { oidcSignInGate } = await import('@/server/router-hono/oidcSignInGate');
  const { compileRouteTrees, fileRoutes } = await import('@/server/router-hono/fileRoutes');
  // Loaded now, while the settings of this service are in place.
  const modules: Record<string, RouteModule> = {};
  for (const [file, load] of Object.entries(routeModules)) modules[file] = await load();
  const { createInternalRpc } = await import('@/server/router-hono/internal-rpc');
  const { OIDCService } = await import('@/server/services/oidc');
  const { oauthAppStore } = await import('@/server/services/oidc/apps');
  const internalTokens = await import('@/libs/trpc/utils/internalJwt');
  const { issueToken } = await import('@/libs/oidc-provider/issueToken');
  const loginTokens = await import('@/libs/oidc-provider/jwt');
  const { revokeOIDCArtifactsByUserId } = await import('@/libs/oidc-provider/access-control');
  const { clearMismatchedOIDCSession } = await import('@/libs/oidc-provider/session-cleanup');
  const { KeyVaultsGateKeeper } = await import('@/server/modules/KeyVaultsEncrypt');
  const keeper = await KeyVaultsGateKeeper.initWithEnvKey();

  const app = new Hono();
  app.use('*', requestScopeModule.requestScope());
  app.use('/oidc/*', oidcSignInGate());
  app.use('*', fileRoutes(compileRouteTrees([{ modules, root: '../../../../routeHandlers' }])));

  const { close, origin } = await listen(app);
  const rpc = createInternalRpc();
  // On a free port, not the one in the settings: other services run beside this one.
  if (rpc && internalPort) internalPort.answer = (request) => rpc.app.fetch(request);

  return {
    OIDCService,
    /** The apps on the settings page of a user or a workspace. */
    apps: (userId: string, workspaceId?: string) => oauthAppStore(db, userId, workspaceId),
    /** What happens in a browser when `userId` signs in to the web app. */
    clearMismatchedSession: async (userId: string, { cookies }: Browser) => {
      const written: unknown[] = [];
      const cleared = await clearMismatchedOIDCSession(db, userId, {
        getCookie: (name) => cookies.get(name)?.value ?? null,
        setCookie: (...args) => written.push(args),
      });
      return { cleared, written };
    },
    close: async () => {
      await close();
      await internalPort?.close();
    },
    encrypt: keeper.encrypt,
    internalTokens,
    issueToken,
    loginTokens,
    /** What happens when a user is banned or signs out everywhere. */
    revokeUser: (userId: string) => revokeOIDCArtifactsByUserId(db, userId),
    origin,
  };
};

export type MainService = Awaited<ReturnType<typeof startMainService>>;

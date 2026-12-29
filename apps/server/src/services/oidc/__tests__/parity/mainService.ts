import type { AddressInfo } from 'node:net';

import type { InternalTls } from '@lobechat/proto/tls';
import { parse } from 'cookie';
import { Hono } from 'hono';
import { vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { RouteModule } from '@/server/router-hono/fileRoutes';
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

/**
 * Starts the main service's OAuth routes over HTTP, behind the real sign-in gate. Each call loads
 * its own copy of the modules, so two services with different settings can run side by side.
 */
export const startMainService = async (
  db: LobeChatDatabase,
  env: Record<string, string | undefined>,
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
  const { createInternalRpc, createInternalTlsRpc } =
    await import('@/server/router-hono/internal-rpc');
  const { createStandaloneServer } = await import('@/server/router-hono/standaloneServer');
  const { OIDCService } = await import('@/server/services/oidc');
  const { waitForOidcService } = await import('@/server/services/oidc/ready');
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

  const listen = async (it: Hono, tls?: InternalTls) => {
    const { close, listen, server } = createStandaloneServer(it, {
      host: '127.0.0.1',
      keepAliveTimeoutMs: 5000,
      logger: { error: console.error, info: () => {} },
      port: 0,
      shutdownTimeoutMs: 5000,
      tls,
    });
    await listen();
    const { port } = server.address() as AddressInfo;
    // A certificate has a name.
    return { close, origin: tls ? `https://localhost:${port}` : `http://127.0.0.1:${port}` };
  };
  const { close, origin } = await listen(app);
  const certified = createInternalTlsRpc();
  const rpc = certified ?? createInternalRpc();
  // On a free port, not the one in the settings: other services run beside this one.
  const internal = rpc && (await listen(rpc.app, certified?.tls));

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
      await internal?.close();
    },
    encrypt: keeper.encrypt,
    /** Where the OIDC service reaches this one. */
    internalOrigin: internal?.origin ?? '',
    internalTokens,
    issueToken,
    loginTokens,
    /** What happens when a user is banned or signs out everywhere. */
    revokeUser: (userId: string) => revokeOIDCArtifactsByUserId(db, userId),
    origin,
    /** What this server waits for before it takes requests. */
    ready: waitForOidcService,
  };
};

export type MainService = Awaited<ReturnType<typeof startMainService>>;

import type { Server } from 'node:http';

import type { InternalTls } from '@lobechat/proto/tls';
import type { Hono } from 'hono';

import { markStopping } from '../utils/shutdown';
import type { KubernetesLifecycle, LifecycleOptions } from './lifecycle/lifecycle';
import { startKubernetesLifecycle } from './lifecycle/lifecycle';
import { collectGarbage, loadRouteModules, waitForEventLoopIdle } from './lifecycle/startup';
import { installProcessErrorHandlers } from './processErrors';
import { createStandaloneServer, resolveStandaloneOptions } from './standaloneServer';

type HonoStandaloneGlobal = typeof globalThis & {
  __lobeHonoInternalServer?: Server;
  __lobeHonoInternalTlsServer?: Server;
  __lobeHonoStandaloneServer?: Server;
  __lobeHonoStandaloneSignalHandler?: (signal: NodeJS.Signals) => void;
};

const SHUTDOWN_SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

export interface StartStandaloneOptions {
  env?: Record<string, string | undefined>;
  /** What only LobeHub's other services may call, on a port of its own. */
  internalRpc?: { app: Hono; port: number };
  /** The same for those that show a certificate, on another port. */
  internalTlsRpc?: { app: Hono; port: number; tls: InternalTls };
  lifecycle?: LifecycleOptions;
  routeLoaders?: Record<string, () => Promise<unknown>>;
}

const closePreviousServer = (previousServer: Server | undefined) =>
  new Promise<void>((resolve) => {
    if (!previousServer?.listening) {
      resolve();
      return;
    }

    previousServer.close(() => resolve());
  });

export const isLifecycleEnabled = (env: Record<string, string | undefined>) =>
  env.NODE_ENV === 'production' && !!env.DEPLOY_PLATFORM;

export const startStandalone = async (
  app: Hono,
  {
    env = process.env,
    internalRpc,
    internalTlsRpc,
    lifecycle: lifecycleOptions,
    routeLoaders = {},
  }: StartStandaloneOptions = {},
) => {
  const standaloneGlobal = globalThis as HonoStandaloneGlobal;
  const withLifecycle = isLifecycleEnabled(env);
  const options = resolveStandaloneOptions(env);
  // The lifecycle watchdog (SHUTDOWN_TIMEOUT_MS) bounds the shutdown; a timeout of the server's
  // own would cut it shorter.
  if (withLifecycle) delete options.shutdownTimeoutMs;
  const [internal, internalTls] = [internalRpc, internalTlsRpc].map(
    (it) =>
      it && createStandaloneServer(it.app, { ...options, ...it, shutdownTimeoutMs: undefined }),
  );
  const { close, listen, server } = createStandaloneServer(app, {
    ...options,
    // Last, and within the same timeout: a request of the application may need a service that calls
    // back.
    onDrained: () => Promise.all([internal?.close(), internalTls?.close()]),
  });

  await closePreviousServer(standaloneGlobal.__lobeHonoStandaloneServer);
  standaloneGlobal.__lobeHonoStandaloneServer = server;
  await closePreviousServer(standaloneGlobal.__lobeHonoInternalServer);
  standaloneGlobal.__lobeHonoInternalServer = internal?.server;
  await closePreviousServer(standaloneGlobal.__lobeHonoInternalTlsServer);
  standaloneGlobal.__lobeHonoInternalTlsServer = internalTls?.server;

  const previousHandler = standaloneGlobal.__lobeHonoStandaloneSignalHandler;
  let shuttingDown = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    markStopping();
    console.info(`Hono runtime received ${signal}, draining in-flight requests and after() tasks`);
    void close().then((result) => {
      console.info(
        result === 'closed'
          ? 'Hono runtime stopped'
          : `Hono runtime shutdown timed out after ${options.shutdownTimeoutMs}ms`,
      );
      process.exit(result === 'closed' ? 0 : 1);
    });
  };
  for (const signal of SHUTDOWN_SIGNALS) {
    if (previousHandler) process.off(signal, previousHandler);
    process.on(signal, onSignal);
  }
  standaloneGlobal.__lobeHonoStandaloneSignalHandler = onSignal;

  let lifecycle: KubernetesLifecycle | undefined;
  if (withLifecycle) lifecycle = await startKubernetesLifecycle({ env, ...lifecycleOptions });

  await loadRouteModules(routeLoaders);
  await internal?.listen();
  await internalTls?.listen();
  await listen();
  // Only now: an error before this point, such as a port already in use, must still end the process.
  installProcessErrorHandlers();
  console.info(
    `Hono runtime ready at http://${options.host}:${options.port} ` +
      `${Math.round(process.uptime() * 1000)} ms after the process started`,
  );

  if (lifecycle) {
    const started = lifecycle;
    try {
      collectGarbage();
    } catch (error) {
      console.warn(`[startup] garbage collection failed: ${(error as Error).message}`);
    }
    void waitForEventLoopIdle().then((idle) => {
      if (!idle) console.warn('[startup] event loop still busy; reporting started anyway');
      console.info(
        `[startup] settled ${Math.round(process.uptime() * 1000)} ms after the process started`,
      );
      started.markStarted();
    });
  }

  return {
    internalServer: internal?.server,
    internalTlsServer: internalTls?.server,
    lifecycle,
    server,
  };
};

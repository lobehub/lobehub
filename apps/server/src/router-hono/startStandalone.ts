import type { Server } from 'node:http';

import type { Hono } from 'hono';

import type { KubernetesLifecycle, LifecycleOptions } from './lifecycle/lifecycle';
import { DEFAULT_SHUTDOWN_TIMEOUT_MS, startKubernetesLifecycle } from './lifecycle/lifecycle';
import { waitForEventLoopIdle, warmUpRoutes } from './lifecycle/warmup';
import { createStandaloneServer, resolveStandaloneOptions } from './standaloneServer';

type HonoStandaloneGlobal = typeof globalThis & {
  __lobeHonoStandaloneServer?: Server;
  __lobeHonoStandaloneSignalHandler?: (signal: NodeJS.Signals) => void;
};

const SHUTDOWN_SIGNALS: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

export interface StartStandaloneOptions {
  env?: Record<string, string | undefined>;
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
    lifecycle: lifecycleOptions,
    routeLoaders = {},
  }: StartStandaloneOptions = {},
) => {
  const standaloneGlobal = globalThis as HonoStandaloneGlobal;
  const withLifecycle = isLifecycleEnabled(env);
  const options = resolveStandaloneOptions(env);
  // The lifecycle watchdog bounds the shutdown; the server's own timeout must not cut it shorter.
  if (withLifecycle) options.shutdownTimeoutMs = DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const { close, listen, server } = createStandaloneServer(app, options);

  await closePreviousServer(standaloneGlobal.__lobeHonoStandaloneServer);
  standaloneGlobal.__lobeHonoStandaloneServer = server;

  const previousHandler = standaloneGlobal.__lobeHonoStandaloneSignalHandler;
  let shuttingDown = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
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

  await listen();
  console.info(`Hono runtime ready at http://${options.host}:${options.port}`);

  if (lifecycle) {
    const started = lifecycle;
    try {
      if (env.DEPLOY_PLATFORM === 'aws' && env.STARTUP_WARMUP !== '0') {
        await warmUpRoutes(routeLoaders);
      }
    } catch (error) {
      console.warn(`[warmup] skipped: ${(error as Error).message}`);
    }
    void waitForEventLoopIdle().then((idle) => {
      if (!idle) console.warn('[warmup] event loop still busy; reporting started anyway');
      started.markStarted();
    });
  }

  return { lifecycle, server };
};

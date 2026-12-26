import type { Hono, MiddlewareHandler } from 'hono';

import type { RouteModuleTree } from './fileRoutes';
import type { LifecycleOptions } from './lifecycle/lifecycle';

export interface HonoExtensions {
  bootstrap?: () => Promise<void>;
  lifecycle?: Pick<LifecycleOptions, 'extendMetrics' | 'trpcRouters'>;
  middleware: MiddlewareHandler[];
  mounts: { app: Pick<Hono, 'fetch'>; path: string; template: string }[];
  publicPaths?: RegExp[];
  registerTelemetry?: () => Promise<void>;
  routes?: RouteModuleTree;
}

// The hosted build resolves @/server/router-hono/extensions to its own module first.
export const honoExtensions: HonoExtensions = { middleware: [], mounts: [] };

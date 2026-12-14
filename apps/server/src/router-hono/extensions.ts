import type { Hono, MiddlewareHandler } from 'hono';

import type { RouteModuleTree } from './fileRoutes';

export interface HonoExtensions {
  middleware: MiddlewareHandler[];
  mounts: { app: Pick<Hono, 'fetch'>; path: string; template: string }[];
  routes?: RouteModuleTree;
}

// The hosted build resolves @/server/router-hono/extensions to its own module first.
export const honoExtensions: HonoExtensions = { middleware: [], mounts: [] };

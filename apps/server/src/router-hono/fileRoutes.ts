import type { MiddlewareHandler } from 'hono';

import { toRouteRequest } from '../utils/routeRequest';

type RouteParams = Record<string, string | string[]>;

export type RouteHandler = (
  request: Request,
  context: { params: Promise<RouteParams> },
) => Response | Promise<Response>;

export type RouteModule = Partial<Record<string, unknown>>;

type Segment =
  | { kind: 'catchAll'; name: string }
  | { kind: 'dynamic'; name: string }
  | { kind: 'optionalCatchAll'; name: string }
  | { kind: 'static'; value: string };

type RouteModuleSource = RouteModule | (() => Promise<RouteModule>);

interface CompiledRoute {
  load: () => Promise<RouteModule>;
  path: string;
  segments: Segment[];
}

const SEGMENT_RANK: Record<Segment['kind'], number> = {
  catchAll: 2,
  dynamic: 1,
  optionalCatchAll: 3,
  static: 0,
};

export const compileRoutePath = (routePath: string): Segment[] =>
  routePath
    .split('/')
    .filter(Boolean)
    .map((part): Segment => {
      const optional = /^\[\[\.\.\.(.+)\]\]$/.exec(part);
      if (optional) return { kind: 'optionalCatchAll', name: optional[1]! };
      const catchAll = /^\[\.\.\.(.+)\]$/.exec(part);
      if (catchAll) return { kind: 'catchAll', name: catchAll[1]! };
      const dynamic = /^\[(.+)\]$/.exec(part);
      if (dynamic) return { kind: 'dynamic', name: dynamic[1]! };
      return { kind: 'static', value: part };
    });

const compareRoutes = (a: CompiledRoute, b: CompiledRoute) => {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let index = 0; index < length; index += 1) {
    const left = a.segments[index];
    const right = b.segments[index];
    if (!left) return 1;
    if (!right) return -1;
    const rank = SEGMENT_RANK[left.kind] - SEGMENT_RANK[right.kind];
    if (rank !== 0) return rank;
  }
  return 0;
};

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export const matchRoute = (segments: Segment[], pathname: string): RouteParams | undefined => {
  const parts = pathname.split('/').filter(Boolean);
  const params: RouteParams = {};

  for (const [index, segment] of segments.entries()) {
    const part = parts[index];
    switch (segment.kind) {
      case 'static': {
        if (part !== segment.value) return;
        break;
      }
      case 'dynamic': {
        if (part === undefined) return;
        params[segment.name] = decode(part);
        break;
      }
      case 'catchAll':
      case 'optionalCatchAll': {
        const rest = parts.slice(index).map(decode);
        if (rest.length === 0 && segment.kind === 'catchAll') return;
        if (rest.length > 0) params[segment.name] = rest;
        return params;
      }
    }
  }

  return parts.length === segments.length ? params : undefined;
};

// The bundler's import.meta.glob never descends into dot directories, so the handlers for
// /.well-known/* live under well-known/.
export const routePathOf = (file: string, rootPrefix: string) =>
  file
    .slice(rootPrefix.length)
    .replace(/\/route\.ts$/, '')
    .replace(/^\/well-known(?=\/|$)/, '/.well-known') || '/';

export interface RouteModuleTree {
  modules: Record<string, RouteModuleSource>;
  root: string;
}

// A later tree replaces the routes an earlier one declares at the same path.
export const compileRouteTrees = (trees: RouteModuleTree[]): CompiledRoute[] => {
  const byPath = new Map<string, CompiledRoute>();
  for (const { modules, root } of trees) {
    for (const [file, source] of Object.entries(modules)) {
      const path = routePathOf(file, root);
      const load = typeof source === 'function' ? source : () => Promise.resolve(source);
      byPath.set(path, { load, path, segments: compileRoutePath(path) });
    }
  }
  return [...byPath.values()].sort(compareRoutes);
};

export const compileRouteModules = (modules: Record<string, RouteModuleSource>, root: string) =>
  compileRouteTrees([{ modules, root }]);

// Next.js file-system route semantics for handler modules that export GET, POST, …
export const fileRoutes = (routes: CompiledRoute[]): MiddlewareHandler => {
  return async (c, next) => {
    const { pathname } = new URL(c.req.url);
    for (const route of routes) {
      const params = matchRoute(route.segments, pathname);
      if (!params) continue;

      const module = await route.load();
      const method = c.req.method.toUpperCase();
      const handler = (module[method] ?? (method === 'HEAD' ? module.GET : undefined)) as
        RouteHandler | undefined;
      if (typeof handler !== 'function') {
        const allow = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].filter(
          (name) => typeof module[name] === 'function',
        );
        return new Response(null, { headers: { Allow: allow.join(', ') }, status: 405 });
      }

      return handler(toRouteRequest(c.req.raw), { params: Promise.resolve(params) });
    }

    await next();
  };
};

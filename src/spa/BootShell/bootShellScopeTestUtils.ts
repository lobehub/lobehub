import type { RouteObject } from 'react-router';

const SCRIPT_OPEN = '<script id="boot-shell-scope">';

interface BootShellScopeInput {
  cookie?: string;
  pathname: string;
  status?: Record<string, unknown>;
}

export interface BootShellScopeResult {
  /** `data-boot-shell` on `<html>`, or `undefined` when the page keeps the logo. */
  mode?: string;
  navWidth?: string;
}

/**
 * Runs the inline `boot-shell-scope` script of an `index.html` against a fake
 * document, so a test exercises the exact code the browser runs before the
 * bundle loads.
 */
export const runBootShellScope = (
  html: string,
  { cookie = '', pathname, status }: BootShellScopeInput,
): BootShellScopeResult => {
  const start = html.indexOf(SCRIPT_OPEN);
  if (start < 0) throw new Error('boot-shell-scope script not found');
  const end = html.indexOf('</script>', start);
  const script = html.slice(start + SCRIPT_OPEN.length, end);

  const result: BootShellScopeResult = {};
  const context = {
    document: {
      cookie,
      documentElement: {
        setAttribute: (name: string, value: string) => {
          if (name === 'data-boot-shell') result.mode = value;
        },
        style: {
          setProperty: (name: string, value: string) => {
            if (name === '--boot-nav-width') result.navWidth = value;
          },
        },
      },
    },
    localStorage: {
      getItem: (key: string) =>
        key === 'LOBE_SYSTEM_STATUS' && status ? JSON.stringify(status) : null,
    },
    location: { pathname },
  };

  new Function('document', 'localStorage', 'location', script)(
    context.document,
    context.localStorage,
    context.location,
  );

  return result;
};

const SAMPLE_PARAM = 'acme';

/**
 * One concrete url per route pattern in the tree (params filled with
 * {@link SAMPLE_PARAM}), so a scope check covers every page the router knows,
 * including routes outside the main layout.
 */
export const collectRoutePaths = (routes: RouteObject[], parent = ''): string[] =>
  routes.flatMap((route) => {
    const own = route.path ?? '';
    const joined = own.startsWith('/') ? own : `${parent.replace(/\/$/, '')}/${own}`;
    const concrete = joined
      .split('/')
      .filter((segment) => segment !== '*')
      .map((segment) => (segment.startsWith(':') ? SAMPLE_PARAM : segment.replace(/\?$/, '')))
      .join('/');
    const path = concrete || '/';

    return [path, ...collectRoutePaths(route.children ?? [], path)];
  });

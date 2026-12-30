// @vitest-environment happy-dom
import type { RouteObject } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { desktopRoutes } from './desktopRouter.config';
import { taskDetailLoader } from './taskDetailLoader';

const loaderModule = vi.hoisted(() => ({ evaluated: false }));

// Evaluating the real loader means the task store reached the entry chunk's
// first-screen graph.
vi.mock('@/routes/(main)/task/[taskId]/taskDetailLoader', () => {
  loaderModule.evaluated = true;
  return { taskDetailLoader: vi.fn(async () => null) };
});

const flatten = (routes: RouteObject[]): RouteObject[] =>
  routes.flatMap((route) => [route, ...(route.children ? flatten(route.children) : [])]);

describe('task detail loader wiring', () => {
  it('does not load the store-backed loader while the route tables load', () => {
    expect(loaderModule.evaluated).toBe(false);
  });

  it('pre-hydrates both the workspace and the agent-scoped task detail routes', () => {
    const paths = new Set(
      flatten(desktopRoutes)
        .filter((r) => r.loader === taskDetailLoader)
        .map((r) => r.path),
    );

    expect(paths).toEqual(new Set([':taskId/:slug?', 'task/:taskId/:slug?']));
  });

  it('delegates to the real loader on first use', async () => {
    const { taskDetailLoader: realLoader } =
      await import('@/routes/(main)/task/[taskId]/taskDetailLoader');
    const args = { params: { taskId: 'T-1' }, request: new Request('http://localhost/task/T-1') };

    await expect(taskDetailLoader(args as any)).resolves.toBeNull();
    expect(realLoader).toHaveBeenCalledWith(args);
  });
});

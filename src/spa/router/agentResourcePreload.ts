import { preloadRegisteredRoute } from '@/spa/router/routePreloadRegistry';

/**
 * Route-preload id of an agent's Documents / Skills surface: the layout whose
 * sidebar both share, and the skill page.
 */
export const AGENT_RESOURCE_PRELOAD_ID = 'agent-resources';

/**
 * Download the surface's chunks ahead of opening it, so entering it swaps the
 * sidebar and the page in one frame instead of showing a skeleton for each.
 */
export const preloadAgentResourceRoutes = (): Promise<void> =>
  preloadRegisteredRoute(AGENT_RESOURCE_PRELOAD_ID);

/**
 * Resolve the agent identifier targeted by the current route, supporting both
 * personal (`/agent/:aid`) and workspace-prefixed (`/:workspaceSlug/agent/:aid`)
 * paths.
 */
export const resolveRouteAgentId = (routeAid?: string, pathname?: string): string | undefined => {
  if (routeAid) return routeAid;
  const match = pathname?.match(/^(?:\/[^/]+)?\/agent\/([^#/?]+)/);
  return match?.[1];
};

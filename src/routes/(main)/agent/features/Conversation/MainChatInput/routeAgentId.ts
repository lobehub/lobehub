/**
 * Resolve the target agent id for the current route from React Router params.
 *
 * Only routes that explicitly define an `:aid` param (such as `/agent/:aid`,
 * `/:workspaceSlug/agent/:aid`, and `/popup/agent/:aid`) constrain
 * `MessageFromUrl`. Non-agent routes that happen to contain an `agent` path
 * segment (e.g. `/project/agent/topic/tpc_1`) have no `:aid` param and must
 * return `undefined` so their drafts are never swallowed.
 *
 * On `/popup/agent/:aid` routes (where `AgentIdSync` is not mounted to redirect
 * slug aliases like `inbox` to real agent ids), resolve the slug to its real
 * agent id so the guard matches `ConversationStore.context.agentId`. On main
 * routes, keep the raw slug until `AgentIdSync` redirects so `MessageFromUrl`
 * does not consume `?message=` before the redirect finishes.
 */
export const resolveRouteAgentId = ({
  pathname,
  resolvedAgentId,
  routeAid,
}: {
  pathname?: string;
  resolvedAgentId?: string;
  routeAid?: string;
}): string | undefined => {
  if (!routeAid) return undefined;
  if (pathname?.startsWith('/popup/')) return resolvedAgentId || routeAid;
  return routeAid;
};

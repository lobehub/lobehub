import type { BilledRoute } from './agentRuntimeModelRoute';

/** The request body has to be built again for this route. Nothing was charged. */
export interface AgentRuntimeRouteMoved {
  /**
   * The vendor could not download an image of the request, so the same channel gets it once more
   * with the images in the body. The route of any later answer takes URLs again.
   */
  inlineImages?: true;
  route: BilledRoute;
}

/**
 * Answer a model request of the Go engine that the deployment pays for. The caller has verified the
 * service key. Undefined when this deployment pays for no models.
 */
export const forwardAgentRuntimeModelRequest = async (
  _request: Request,
  _context: { deploymentId: string; protocol: string },
): Promise<AgentRuntimeRouteMoved | Response | undefined> => undefined;

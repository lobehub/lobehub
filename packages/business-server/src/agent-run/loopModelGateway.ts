import type { BilledRoute } from './loopModelRoute';

/** The request body has to be built again for this route. Nothing was charged. */
export interface LoopRouteMoved {
  route: BilledRoute;
}

/**
 * Answer a model request of the Go engine that the deployment pays for. The caller has verified the
 * service key. Undefined when this deployment pays for no models.
 */
export const forwardLoopModelRequest = async (
  _request: Request,
  _context: { deploymentId: string; protocol: string },
): Promise<LoopRouteMoved | Response | undefined> => undefined;

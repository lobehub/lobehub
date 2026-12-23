/**
 * A route of the Go engine that the deployment pays for: the fields of the protocol's
 * `ModelRoute` the hosting deployment decides. It carries no credentials, since the call goes
 * through the deployment's model gateway. The caller adds `paramsJson` and `cardJson`.
 */
export interface BilledRoute {
  apiType: string;
  billed: true;
  channelId: string;
  model: string;
  optionsJson: string;
  provider: string;
  /** Digest of everything here that changes the request body. Opaque to everyone else. */
  revision: string;
  rewritesJson: string;
  routerId: string;
}

export interface ResolveBilledRouteParams {
  /** The metadata the model calls of this run carry, for example `agentShare` and `userAgent`. */
  metadata?: Record<string, unknown>;
  /** The concrete model the run calls. */
  model: string;
  operationId?: string;
  provider: string;
  /** What the user selected, when that is an alias or Auto and `model` was resolved from it. */
  requestedModel?: string;
  topicId?: string | null;
  trigger?: string;
  userId: string;
  workspaceId?: string | null;
}

/** Undefined when the deployment does not pay for this provider. */
export const resolveBilledRoute = async (
  _params: ResolveBilledRouteParams,
): Promise<BilledRoute | undefined> => undefined;

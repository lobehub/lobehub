import type { AgentShareVisitorIds, RequestClient } from '@lobechat/types';

/**
 * A route of the Go engine that the deployment pays for: the fields of the protocol's
 * `ModelRoute` the hosting deployment decides. It carries no credentials, since the call goes
 * through the deployment's model gateway. The caller adds `cardJson` unless the deployment has a
 * card of its own.
 */
export interface BilledRoute {
  apiType: string;
  billed: true;
  cardJson?: string;
  channelId: string;
  model: string;
  optionsJson: string;
  provider: string;
  /** Digest of everything here that changes the request body. Opaque to everyone else. */
  revision: string;
  rewritesJson: string;
  routerId: string;
}

export interface BilledRouteInput {
  /** What the previous engine told the hosted runtime about a call. Channels are chosen by it. */
  metadata: {
    agentShare?: AgentShareVisitorIds;
    billingAgentId?: string;
    client?: RequestClient;
    clientIp?: string;
    operationId: string;
    topicId?: string;
    trigger?: string;
    userAgent?: string;
  };
  /** The concrete model the run calls. */
  model: string;
  operationId: string;
  provider: string;
  /** What the user selected, when that is an alias or Auto and `model` was resolved from it. */
  requestedModel?: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

/** Undefined when the deployment does not pay for this provider. */
export const resolveBilledRoute = async (
  _input: BilledRouteInput,
): Promise<BilledRoute | undefined> => undefined;

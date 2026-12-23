import type { AgentShareVisitorIds } from '@lobechat/types';

import type { ModelRoute } from '@/server/modules/AgentLoop/proto/input_pb';

export interface BilledRouteInput {
  /** What the previous engine told the hosted runtime about a call. Channels are chosen by it. */
  metadata: {
    agentShare?: AgentShareVisitorIds;
    billingAgentId?: string;
    clientIp?: string;
    operationId: string;
    topicId?: string;
    trigger?: string;
    userAgent?: string;
  };
  model: string;
  operationId: string;
  provider: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

/**
 * The route of a model the deployment sells, without a credential: the call goes
 * through its model gateway. Undefined where the deployment sells none.
 */
export const resolveBilledRoute = async (
  _input: BilledRouteInput,
): Promise<ModelRoute | undefined> => undefined;

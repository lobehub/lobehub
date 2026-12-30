import type { AgentHarness } from '@lobechat/types';

import {
  getGatewayServerConfig,
  operationGatewayUrl,
  resolveGatewayModeEnabled,
} from '@/helpers/gatewayMode';
import { canUseGatewayProtocolV2 } from '@/helpers/gatewayProtocol';

import { type GatewayMuxIdentity, isGatewayMuxUnavailable } from './muxRegistry';

/**
 * The user's own socket on the gateway of an engine, or `undefined` when this
 * page must not dial it: gateway mode is off, or this client may not use the
 * multiplexed transport (see `canUseGatewayProtocolV2`). Go always speaks v2.
 *
 * The socket also announces the runs of other tabs and devices. A tab without
 * it does not see them, and its next message would replace such a run instead
 * of joining it.
 */
export const warmupIdentity = (engine?: AgentHarness): GatewayMuxIdentity | undefined => {
  const config = getGatewayServerConfig();
  if (engine === 'go-v1') {
    const gatewayUrl = operationGatewayUrl(config, engine);
    return gatewayUrl ? { engine, gatewayUrl } : undefined;
  }

  if (!config?.agentGatewayUrl || !resolveGatewayModeEnabled() || !canUseGatewayProtocolV2())
    return;
  const identity = { gatewayUrl: config.agentGatewayUrl };
  return isGatewayMuxUnavailable(identity) ? undefined : identity;
};

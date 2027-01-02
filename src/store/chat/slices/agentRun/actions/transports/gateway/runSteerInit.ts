import { isDesktop } from '@lobechat/const';
import type { ChatTopicMetadata, ConversationContext } from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import { topicSelectors } from '@/store/chat/selectors';
import type { ChatStore } from '@/store/chat/store';
import { useUserStore } from '@/store/user';

import { getFollowUpMode } from '../../lifecycle/followUpMode';
import { watchSteerRestart } from '../../lifecycle/steerRestart';
import { gatewayRunOperationMetadata } from './runOperationMetadata';
import {
  readRememberedRuntimeSteerCapability,
  recordRuntimeSteerCapability,
  resolveInitialRunSteerMetadata,
  resolveRuntimeSteerScope,
  type SteerOperationMetadata,
  supportsLocalSteer,
} from './steerCapability';

const readCodexAppServerEnabled = (): boolean =>
  Boolean(useUserStore.getState()?.preference?.lab?.enableCodexAppServer);

/**
 * Resolve initial steer metadata for a starting `sendMessage` op in a
 * single-agent conversation from the loaded agent config and any remembered
 * runtime report.
 */
export const resolveSendSteerMetadata = (
  context: ConversationContext,
  topicMetadata?: ChatTopicMetadata | null,
): SteerOperationMetadata => {
  if (context.groupId) return {};
  const agentConfig = getAgentStoreState?.()?.agentMap?.[context.agentId];
  if (!agentConfig) return {};

  const heteroType = agentConfig.agencyConfig?.heterogeneousProvider?.type;
  const isDesktopLocalPi =
    isDesktop &&
    heteroType === 'pi' &&
    (!agentConfig.agencyConfig?.executionTarget ||
      agentConfig.agencyConfig.executionTarget === 'local');
  if (isDesktopLocalPi) return { liveSteer: true };

  const scope = resolveRuntimeSteerScope({
    agentConfig,
    agentId: context.agentId,
    codexAppServer: readCodexAppServerEnabled(),
    topicMetadata,
  });

  return resolveInitialRunSteerMetadata({
    agentSteerCapability: agentConfig.steerCapability,
    heteroType: heteroType ?? null,
    rememberedLiveSteer: readRememberedRuntimeSteerCapability(
      scope,
      topicMetadata?.heteroLiveSteer,
    ),
  });
};

/** Resolve initial steer metadata for a local Desktop `execHeterogeneousAgent` op. */
export const resolveLocalHeteroSteerMetadata = (heteroType: string): SteerOperationMetadata => {
  const canSteer =
    supportsLocalSteer(heteroType, {
      codexAppServer: readCodexAppServerEnabled(),
    }) && !(heteroType === 'claude-code' && getFollowUpMode() !== 'steer');
  return canSteer ? { liveSteer: true } : { steerUnsupported: true };
};

/**
 * Build initial metadata for a freshly dispatched or reconnected Gateway run,
 * caching any runtime-reported `liveSteer` for subsequent turns.
 */
export const prepareGatewayRunMetadata = ({
  context,
  get,
  heteroType,
  liveSteer,
  operationId,
  topicId,
}: {
  context: ConversationContext;
  get: () => ChatStore;
  heteroType?: string | null;
  liveSteer?: boolean;
  operationId: string;
  topicId?: string;
}) => {
  const agentConfig = getAgentStoreState?.()?.agentMap?.[context.agentId];
  const topicMetadata = topicId ? topicSelectors.getTopicById(topicId)(get())?.metadata : undefined;
  const scope = resolveRuntimeSteerScope({
    agentConfig,
    agentId: context.agentId,
    codexAppServer: readCodexAppServerEnabled(),
    heteroType,
    topicMetadata,
  });
  if (typeof liveSteer === 'boolean') recordRuntimeSteerCapability(scope, liveSteer);

  return gatewayRunOperationMetadata({
    agentSteerCapability: agentConfig?.steerCapability,
    heteroType,
    liveSteer,
    operationId,
    rememberedLiveSteer: readRememberedRuntimeSteerCapability(
      scope,
      topicMetadata?.heteroLiveSteer,
    ),
  });
};

/** Start watching an unsteerable run immediately so `restartUnsteerableRun` acts without delay. */
export const watchRunIfSteerUnsupported = (
  metadata: SteerOperationMetadata,
  params: { context: ConversationContext; get: () => ChatStore; operationId: string },
): void => {
  if (metadata.steerUnsupported) {
    void watchSteerRestart(params).catch((error) =>
      console.error('[runSteerInit] watching for a steer restart failed:', error),
    );
  }
};

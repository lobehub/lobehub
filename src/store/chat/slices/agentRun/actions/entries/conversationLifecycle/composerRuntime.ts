import { isHeterogeneousAgentModelId } from '@lobechat/const';
import type { LobeAgentAgencyConfig } from '@lobechat/types';

import {
  type RuntimeSelectionContext,
  selectRuntimeType,
} from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';

export function resolveComposerRuntime(options: {
  agencyConfig?: LobeAgentAgencyConfig;
  forceRuntime?: RuntimeSelectionContext['parentRuntime'];
  isGatewayMode: boolean;
  isWorkspaceAgent: boolean;
  model?: string;
  workspaceScoped?: boolean;
}) {
  const { agencyConfig, forceRuntime, isGatewayMode, isWorkspaceAgent, model, workspaceScoped } =
    options;
  // Legacy agents may only carry `model: '<cli-type>'`. Keep gateway routing
  // unchanged when it is available. Recover the provider when gateway mode is
  // off so desktop can still spawn locally and non-desktop (Android/web) still
  // routes through Gateway instead of the Provider API.
  const heterogeneousProvider =
    agencyConfig?.heterogeneousProvider ??
    (!isGatewayMode && isHeterogeneousAgentModelId(model) ? { type: model } : undefined);
  const runtimeType = selectRuntimeType({
    boundDeviceId: agencyConfig?.boundDeviceId,
    executionTarget: agencyConfig?.executionTarget,
    heterogeneousProvider,
    isGatewayMode,
    isWorkspaceAgent,
    // Callers that need to pin the runtime (e.g. task topics that were
    // started server-side via runTask) pass `forceRuntime` to override
    // the agent's local/cloud preference.
    parentRuntime: forceRuntime,
    workspaceScoped,
  });
  return { heterogeneousProvider, runtimeType };
}

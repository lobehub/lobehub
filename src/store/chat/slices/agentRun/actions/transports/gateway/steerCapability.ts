import {
  getHeterogeneousAgentSteerCapability,
  type HeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import type { AgentSteerCapability, ChatTopicMetadata } from '@lobechat/types';

import type { OperationMetadata } from '@/store/chat/slices/operation/types';

/**
 * Whether a local heterogeneous run can take a message mid-run: Claude Code
 * (SDK input stream, or a CLI whose input stays open), Codex over app-server
 * (`turn/steer`), Pi (`steer`), and Antigravity or Devin over ACP. Other ACP
 * agents, one-shot CLIs, and Codex `exec` send it once the run ends.
 */
export const supportsLocalSteer = (
  agentType: HeterogeneousAgentType | string,
  options: { codexAppServer?: boolean },
): boolean =>
  agentType === 'antigravity' ||
  agentType === 'claude-code' ||
  agentType === 'devin' ||
  agentType === 'pi' ||
  (agentType === 'codex' && !!options.codexAppServer);

export type SteerOperationMetadata = Partial<
  Pick<OperationMetadata, 'liveSteer' | 'steerUnsupported'>
>;

export interface RuntimeSteerScope {
  agentId: string;
  authMode?: string;
  codexAppServer?: boolean;
  deviceId?: string | null;
  executionTarget?: string;
  heteroType: string;
}

const rememberedRuntimeSteer = new Map<string, boolean>();

/**
 * Scope key for caching a runtime-dependent heterogeneous agent's reported
 * live-steer capability (Codex `app-server` vs `codex exec`, Devin ACP).
 * Switching devices, execution target, auth mode, or the Codex App Server lab
 * toggle invalidates the entry so a previous runtime's report is never misapplied.
 */
export const buildRuntimeSteerCacheKey = (scope: RuntimeSteerScope): string =>
  [
    scope.agentId,
    scope.heteroType,
    scope.deviceId ?? scope.executionTarget ?? 'default',
    scope.authMode ?? '',
    scope.heteroType === 'codex' ? (scope.codexAppServer ? 'app-server' : 'exec') : '',
  ].join('|');

/** Remember the live-steer capability reported when a runtime-dependent turn starts. */
export const recordRuntimeSteerCapability = (
  scope: RuntimeSteerScope | undefined,
  liveSteer: boolean,
): void => {
  if (!scope || getHeterogeneousAgentSteerCapability(scope.heteroType) !== 'runtime') return;
  rememberedRuntimeSteer.set(buildRuntimeSteerCacheKey(scope), liveSteer);
};

/**
 * Reuse the last reported live-steer capability for a runtime-dependent agent:
 * prefers the in-memory report from an earlier turn in this session (works
 * across topics for the same agent and target), then falls back to the topic's
 * persisted `heteroLiveSteer` when it was recorded for the same device.
 */
export const readRememberedRuntimeSteerCapability = (
  scope: RuntimeSteerScope | undefined,
  topicHeteroLiveSteer?: ChatTopicMetadata['heteroLiveSteer'],
): boolean | undefined => {
  if (!scope || getHeterogeneousAgentSteerCapability(scope.heteroType) !== 'runtime')
    return undefined;
  const cached = rememberedRuntimeSteer.get(buildRuntimeSteerCacheKey(scope));
  if (cached !== undefined) return cached;
  if (!topicHeteroLiveSteer) return undefined;
  if ((topicHeteroLiveSteer.deviceId ?? null) !== (scope.deviceId ?? null)) return undefined;
  if ((topicHeteroLiveSteer.authMode ?? '') !== (scope.authMode ?? '')) return undefined;
  if (
    scope.heteroType === 'codex' &&
    topicHeteroLiveSteer.codexAppServer !== Boolean(scope.codexAppServer)
  ) {
    return undefined;
  }
  return topicHeteroLiveSteer.liveSteer;
};

/** Test-only: clear the in-memory runtime steer capability cache. */
export const resetRememberedRuntimeSteer = (): void => {
  rememberedRuntimeSteer.clear();
};

interface SteerScopeAgentConfig {
  agencyConfig?: {
    boundDeviceId?: string | null;
    executionTarget?: string;
    heterogeneousProvider?: {
      authMode?: string;
      type?: string;
    } | null;
  } | null;
}

/** Derive the runtime steer cache scope from the agent config and topic metadata. */
export const resolveRuntimeSteerScope = ({
  agentConfig,
  agentId,
  codexAppServer,
  heteroType,
  topicMetadata,
}: {
  agentConfig?: SteerScopeAgentConfig;
  agentId?: string;
  codexAppServer?: boolean;
  heteroType?: string | null;
  topicMetadata?: ChatTopicMetadata | null;
}): RuntimeSteerScope | undefined => {
  const effectiveHeteroType =
    typeof heteroType === 'string'
      ? heteroType
      : agentConfig?.agencyConfig?.heterogeneousProvider?.type;
  if (!agentId || !effectiveHeteroType) return undefined;

  const agency = agentConfig?.agencyConfig;
  const deviceId =
    topicMetadata?.runningOperation?.deviceId ??
    topicMetadata?.boundDeviceId ??
    agency?.boundDeviceId ??
    null;

  return {
    agentId,
    authMode: agency?.heterogeneousProvider?.authMode,
    codexAppServer,
    deviceId,
    executionTarget: agency?.executionTarget,
    heteroType: effectiveHeteroType,
  };
};

/**
 * Resolve the initial `liveSteer` / `steerUnsupported` metadata for a starting
 * or reconnected operation before its first `stream_start` arrives.
 *
 * Precedence:
 * 1. Explicit `liveSteer` reported by the server dispatch or running marker.
 * 2. Native runtime (`heteroType === null`) — always steerable.
 * 3. Static capability of `heteroType` (authoritative even for `@Agent` runs)
 *    or the loaded agent's `steerCapability`.
 * 4. Remembered runtime report from an earlier turn (`'runtime'` harnesses).
 * 5. Unknown (`{}`) — stays in the tray without claiming steer is unsupported
 *    and without prematurely triggering `restartUnsteerableRun`.
 */
export const resolveInitialRunSteerMetadata = ({
  agentSteerCapability,
  heteroType,
  liveSteer,
  rememberedLiveSteer,
}: {
  agentSteerCapability?: AgentSteerCapability;
  heteroType?: string | null;
  liveSteer?: boolean;
  rememberedLiveSteer?: boolean;
}): SteerOperationMetadata => {
  if (liveSteer === true) return { liveSteer: true };
  if (liveSteer === false) return { steerUnsupported: true };

  if (heteroType === null) return {};

  const capability: AgentSteerCapability | undefined =
    typeof heteroType === 'string'
      ? getHeterogeneousAgentSteerCapability(heteroType)
      : agentSteerCapability;

  if (capability === 'supported') return { liveSteer: true };
  if (capability === 'unsupported') return { steerUnsupported: true };
  if (capability === 'runtime') {
    if (rememberedLiveSteer === true) return { liveSteer: true };
    if (rememberedLiveSteer === false) return { steerUnsupported: true };
  }

  return {};
};

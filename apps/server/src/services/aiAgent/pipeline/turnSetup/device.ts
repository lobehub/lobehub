import type { TopicModel } from '@/database/models/topic';
import { resolveToolMode } from '@/helpers/executionTarget';
import type { AgentConfigWithId } from '@/server/services/agent';

/**
 * A device the caller required would not be used: the agent's fixed execution
 * target drops it, or the agent is in chat mode, whose runs use no device.
 */
export class RequestedDeviceIgnoredError extends Error {
  constructor(
    readonly deviceId: string,
    readonly reason: 'chat-mode' | 'fixed-target' = 'fixed-target',
  ) {
    super(
      reason === 'chat-mode'
        ? `This agent is in chat mode, which runs on no device, so device ${deviceId} would be ignored. Drop the device, or switch the agent to agent mode.`
        : `This agent always runs on its configured execution target, so device ${deviceId} would be ignored. Drop the device, or have a workspace admin change the agent's execution target.`,
    );
    this.name = 'RequestedDeviceIgnoredError';
  }
}

// Shared by read-only admission and the authoritative turn setup. Project
// directories and pending moves are applied only by the latter.
export function initialTurnDevice(
  workspaceId: string | undefined,
  agentConfig: AgentConfigWithId,
  requestedDeviceId?: string,
  requireDevice?: boolean,
) {
  const isFixedExecutionTargetSelection =
    !!workspaceId && agentConfig.agencyConfig?.executionTargetSelectionPolicy === 'fixed';
  const isFixedDeviceTarget =
    isFixedExecutionTargetSelection && agentConfig.agencyConfig?.executionTarget === 'device';
  // A caller that needs the run on its device (`lh topic send --new --device`)
  // must not be told it was sent there when the fixed target drops the device.
  // `agentConfig` already carries the caller's EFFECTIVE policy (a managing
  // caller's or a private agent's fixed policy is lifted upstream, in
  // `resolveRunAgentConfig`), and nothing is written yet.
  if (
    requireDevice &&
    requestedDeviceId &&
    isFixedExecutionTargetSelection &&
    !(isFixedDeviceTarget && agentConfig.agencyConfig?.boundDeviceId === requestedDeviceId)
  ) {
    throw new RequestedDeviceIgnoredError(requestedDeviceId);
  }
  // Nor when the agent is in chat mode: its run resolves to no execution
  // target, so the device would neither be used nor, asleep, be woken.
  if (
    requireDevice &&
    requestedDeviceId &&
    resolveToolMode(agentConfig.chatConfig ?? undefined) === 'chat'
  ) {
    throw new RequestedDeviceIgnoredError(requestedDeviceId, 'chat-mode');
  }
  const effectiveRequestedDeviceId = isFixedExecutionTargetSelection
    ? undefined
    : requestedDeviceId;
  const topicBoundDeviceId = isFixedDeviceTarget
    ? agentConfig.agencyConfig?.boundDeviceId
    : isFixedExecutionTargetSelection
      ? undefined
      : requestedDeviceId;

  return {
    isFixedExecutionTargetSelection,
    isFixedDeviceTarget,
    effectiveRequestedDeviceId,
    topicBoundDeviceId,
  };
}

export function pinnedTurnDevice(
  existingTopic: Awaited<ReturnType<TopicModel['findById']>> | undefined,
  canUseTopicPin: boolean,
  agentConfig: AgentConfigWithId,
  requestedDeviceId: string | undefined,
  isFixedExecutionTargetSelection: boolean,
) {
  // A conversation stays on the machine it already ran on: its cwd and CLI
  // session live there, so the agent-level target (the default for NEW
  // topics) must not move a later turn elsewhere. An explicit request device
  // (the picker's in-process preset, a task/sub-agent override) and a fixed
  // workspace target still win. `auto` picked a fresh online device every
  // run, so its own earlier pick never pins the conversation — but a device
  // the caller chose explicitly did (see `deviceBindingPinned` below).
  const topicPinnedDeviceId = canUseTopicPin ? existingTopic?.metadata?.boundDeviceId : undefined;
  // A binding the caller chose for this conversation (`--device`, the
  // composer preset, a project directory) is a promise, not an auto pick:
  // later turns stay there even for an `auto` agent, which would otherwise
  // grab whichever machine is online now.
  const topicDeviceBindingPinned =
    canUseTopicPin && existingTopic?.metadata?.deviceBindingPinned === true;
  // Only an explicit `auto` re-picks a device every turn. An unset target is
  // a concrete platform default (`local` / `none`), so its conversation
  // stays on the machine it ran on, like any other target.
  const autoTargetSelected = agentConfig.agencyConfig?.executionTarget === 'auto';
  // A project-directory topic already routed to its directory's device above.
  if (
    !requestedDeviceId &&
    !existingTopic?.projectWorkingDirectoryId &&
    topicPinnedDeviceId &&
    !isFixedExecutionTargetSelection &&
    (!autoTargetSelected || topicDeviceBindingPinned)
  ) {
    return topicPinnedDeviceId;
  }
}

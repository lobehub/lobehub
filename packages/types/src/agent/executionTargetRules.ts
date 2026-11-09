import { BRANDING_NAME } from '@lobechat/business-const';

import type { ConversationMode } from '../topic';
import type { DeviceExecutionTarget, ExecutionPlan } from './agencyConfig';
import type { RuntimeEnvMode } from './agentConfig';
import type { LobeAgentChatConfig } from './chatConfig';

export const normalizeAgentChatConfigMode = <
  T extends Pick<LobeAgentChatConfig, 'enableAgentMode' | 'toolMode'>,
>(
  config: T,
): T => {
  if (!config || config.toolMode === 'custom') return config;
  if (config.enableAgentMode !== false && config.toolMode !== 'chat') return config;
  return {
    ...config,
    ...(config.enableAgentMode === false ? { enableAgentMode: true } : {}),
    ...(config.toolMode === 'chat' ? { toolMode: 'agent' as const } : {}),
  };
};

export const withConversationMode = (
  config: LobeAgentChatConfig,
  mode?: ConversationMode,
): LobeAgentChatConfig => {
  if (config?.toolMode === 'custom') {
    return mode === 'agent' ? { ...config, enableAgentMode: true } : config;
  }
  const normalized = normalizeAgentChatConfigMode(config);
  if (!mode) return normalized;
  return { ...normalized, enableAgentMode: true, toolMode: 'agent' };
};

/**
 * Tool-resolution mode: user-facing Chat mode is retired, so historical
 * `toolMode: 'chat'` and `enableAgentMode: false` configs normalize to
 * `'agent'`. `'custom'` (the toolset is exactly the agent's declared plugins)
 * is preserved for focused builtin system agents.
 */
export const resolveToolMode = (
  chatConfig: Pick<LobeAgentChatConfig, 'enableAgentMode' | 'toolMode'> | undefined | null,
): 'agent' | 'chat' | 'custom' => (chatConfig?.toolMode === 'custom' ? 'custom' : 'agent');

/** The runtime-mode tool gate (`cloud` / `local` / `none`) of an execution target. */
export const executionTargetToRuntimeMode = (target: DeviceExecutionTarget): RuntimeEnvMode => {
  switch (target) {
    case 'local': {
      return 'local';
    }
    case 'sandbox': {
      return 'cloud';
    }
    default: {
      return 'none';
    }
  }
};

export const isDeviceCapablePlan = (plan: ExecutionPlan): boolean =>
  plan.kind === 'device' || plan.kind === 'device-unrouted' || plan.kind === 'device-wakeable';

/**
 * The run is committed to ONE device: either already routed (`device`, which
 * includes the opt-in `auto` single-online activation), bound to a managed
 * cloud device that is starting (`device-wakeable`), or locked to an explicit
 * binding that is currently offline (`bound-device-offline` waits for that
 * machine rather than hopping elsewhere). A locked run has no device
 * decision left, so the remote-device picker must not exist for it — not even
 * as an activator-discoverable manifest, since explicit activation bypasses
 * the rule-layer gates.
 */
export const isDeviceLockedPlan = (plan: ExecutionPlan): boolean =>
  plan.kind === 'device' ||
  plan.kind === 'device-wakeable' ||
  (plan.kind === 'device-unrouted' && plan.reason === 'bound-device-offline');

/**
 * Browser calls of the run go to the conversation's sandbox: it has none of the user's machines to
 * open a page on. A run that is waking a cloud device waits for that one instead.
 */
export const usesSandboxBrowser = (plan: ExecutionPlan): boolean =>
  plan.kind === 'sandbox' || plan.kind === 'device-unrouted';

/**
 * What the model is told when it reaches for the remote-device picker on a
 * locked run. The picker is walled off (see {@link isDeviceLockedPlan}), so
 * without this it only looks missing ("Not found", "no available tool") and
 * the model keeps retrying, or gives up without telling the user that switching
 * devices is theirs to do.
 */
export const describeLockedDevicePicker = (plan: ExecutionPlan): string | undefined => {
  if (!isDeviceLockedPlan(plan)) return;

  const switchHint =
    'You cannot activate another device from here. If the user wants a different device, tell them to pick it in the device selector of the chat input and send the message again.';

  switch (plan.kind) {
    case 'device': {
      return `Device switching is off for this run: it is locked to device "${plan.deviceId}", where the Local System tools already run. ${switchHint}`;
    }
    case 'device-wakeable': {
      return `Device switching is off for this run: it is locked to the managed cloud device "${plan.deviceId}", which is starting. Its tools answer DEVICE_WAKING until it is online; wait and retry them. ${switchHint}`;
    }
    default: {
      return `Device switching is off for this run: it is locked to the user's bound device, which is offline. Tell the user to reconnect it (${BRANDING_NAME} desktop app or \`lh connect\`). ${switchHint}`;
    }
  }
};

/**
 * Why the remote-device picker is missing from this run, for any plan that
 * withholds it: a locked run (see {@link describeLockedDevicePicker}), or a
 * run with no device at all (`none` / `sandbox`). A bare "Not found" in the
 * no-device case reads as a typo, so the model retries or tells the user the
 * tool is broken. It should tell them the run has no device and how to pick
 * one. Returns `undefined` when the picker is offered, so an unresolved name
 * there really is a typo.
 *
 * A `none` / `sandbox` plan is also what a run denied device access collapses
 * to (share visitors, untrusted bot senders). Those callers have no device
 * selector to use, so pass `canUseDevice: false` to get wording that promises
 * none.
 */
export const describeWithheldDevicePicker = (
  plan: ExecutionPlan,
  options?: { canUseDevice?: boolean },
): string | undefined => {
  if (plan.kind !== 'none' && plan.kind !== 'sandbox') return describeLockedDevicePicker(plan);

  if (options?.canUseDevice === false)
    return 'Device tools (Remote Device, Local System) are not available in this conversation, and no device can be activated from here. Tell the user this cannot be done on one of their computers from this conversation.';

  const environment =
    plan.kind === 'sandbox' ? 'runs in the cloud sandbox' : 'has no execution environment';

  return `This run ${environment} and no device, so device tools (Remote Device, Local System) are not offered and no other device can be activated from here. If the user wants this done on one of their computers, tell them to pick that device in the device selector of the chat input and send the message again.`;
};

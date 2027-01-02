import { CredsApiName, isCredsIdentifier } from '@lobechat/builtin-tool-creds';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { isSkillsIdentifier } from '@lobechat/builtin-tool-skills';
import { getUserDisabledToolIds } from '@lobechat/builtin-tools';
import type { LobeToolManifest } from '@lobechat/context-engine';
import type {
  AgentPluginEntry,
  ChatToolPayload,
  ContextReplayExecutionBinding,
  ConversationMode,
  LobeAgentChatConfig,
} from '@lobechat/types';
import {
  getOptedInPluginIds,
  manifestBaseIdentifier,
  normalizeBuiltinToolIdentifier,
  normalizeBuiltinToolIdentifiers,
  resolveToolMode,
  withConversationMode,
} from '@lobechat/types';
import { safeParseJSON } from '@lobechat/utils';

import { isDeviceToolIdentifier } from './deviceTools';

type ExecutionTarget = 'auto' | 'local' | 'device' | 'sandbox' | 'none';

/** `builtin-skills` APIs that run something; the rest read skill content or author skills. */
const SKILL_EXEC_API_NAMES = new Set(['execScript', 'runCommand', 'exportFile']);

export type ToolDispatchRefusalReason =
  | 'api_unavailable'
  | 'conversation_mode'
  | 'custom_tool_set'
  | 'device_changed'
  | 'execution_disabled'
  | 'tool_disabled';

/**
 * A dispatch-time refusal. `reason` and `detail` let hosts log the compared
 * values; the message is what the model (and the user reading the tool
 * result) sees, so every device/environment refusal names both sides and the
 * one action that recovers — retrying the call in the same run never does.
 */
export class ToolDispatchRefusedError extends Error {
  readonly reason: ToolDispatchRefusalReason;
  readonly detail?: Record<string, string | null>;

  constructor(
    reason: ToolDispatchRefusalReason,
    message: string,
    detail?: Record<string, string | null>,
  ) {
    super(message);
    this.name = 'ToolDispatchRefusedError';
    this.reason = reason;
    this.detail = detail;
  }
}

/**
 * The device the persisted binding points a NEW run at: the topic pin wins
 * over the agent's bound device (`turnSetup` routes a reused topic to its pin).
 */
export const bindingDeviceId = (binding: ContextReplayExecutionBinding): string | null =>
  binding.topicDeviceId ?? binding.agentDeviceId ?? null;

const describeDevice = (deviceId: string | null | undefined) =>
  deviceId ? `device ${deviceId}` : 'no device (cloud sandbox)';

/**
 * Send only vault references to the dispatch check. In particular, the
 * command itself must never travel in a policy query. Invalid arguments
 * are rejected separately by the executor.
 */
export const getToolCredentialKeys = (
  payload: Pick<ChatToolPayload, 'identifier' | 'apiName' | 'arguments'>,
) => {
  const { identifier, apiName } = payload;
  if (isCredsIdentifier(identifier)) {
    const args = safeParseJSON<{ key?: unknown; keys?: unknown }>(payload.arguments);
    if (apiName === CredsApiName.injectCredsToSandbox)
      return Array.isArray(args?.keys)
        ? args.keys.filter((key): key is string => typeof key === 'string')
        : undefined;
    if (typeof args?.key === 'string') return [args.key];
  }
  if (identifier === LocalSystemIdentifier && apiName === 'runCommand') {
    const key = safeParseJSON<{ credentialKey?: unknown }>(payload.arguments)?.credentialKey;
    if (typeof key === 'string') return [key];
  }
};

export const assertToolDispatchPolicy = (input: {
  apiName: string;
  chatConfig?: LobeAgentChatConfig | null;
  conversationMode?: ConversationMode;
  credentialKeys?: string[];
  /** The persisted binding now (topic pin, agent device, agent target). */
  currentBinding?: ContextReplayExecutionBinding;
  /** The persisted binding this run started under (`state.binding.executionBinding`). */
  expectedBinding?: ContextReplayExecutionBinding;
  /**
   * The device THIS RUN is routed to (`resolveRunActiveDeviceId`), or
   * undefined when it runs without one (cloud-sandbox fallback, unrouted).
   * Never compared with the persisted binding on its own: the run's device is
   * resolved from the plan, which may differ from the pin by design.
   */
  expectedDeviceId?: string;
  /** The agent's persisted execution target now. */
  executionTarget?: ExecutionTarget;
  /** Tools the run itself granted beyond the agent's plugins; see `OperationToolSet.grantedToolIds`. */
  grantedToolIds?: string[];
  identifier: string;
  manifest?: LobeToolManifest;
  plugins?: AgentPluginEntry[];
}) => {
  const disabled = input.chatConfig?.disabledCredentialKeys;
  if (disabled?.length && input.credentialKeys?.some((key) => disabled.includes(key)))
    throw new ToolDispatchRefusedError(
      'tool_disabled',
      'A requested credential is disabled for this agent. Ask the user to enable it in the agent’s Credentials settings before trying again.',
    );

  const isDeviceTool = isDeviceToolIdentifier(input.identifier);
  const isSkillExec =
    isSkillsIdentifier(input.identifier) && SKILL_EXEC_API_NAMES.has(input.apiName);
  const needsExecutionEnvironment =
    isDeviceTool || input.identifier === 'lobe-cloud-sandbox' || isSkillExec;

  // Only a target the user switched to `none` AFTER this run started revokes
  // its execution tools. A run that started under `none` already got exactly
  // the tools its plan allows (a topic pinned to a device still routes there),
  // and reading skill content needs no environment at all. `null` is a
  // recorded unset target (a platform default such as desktop `local`), so a
  // switch from it to `none` is a change; only an old snapshot without the
  // field (`undefined`) cannot tell and is left to the run's plan.
  const startedTarget = input.expectedBinding?.executionTarget;
  if (
    needsExecutionEnvironment &&
    input.executionTarget === 'none' &&
    startedTarget !== undefined &&
    startedTarget !== 'none'
  )
    throw new ToolDispatchRefusedError(
      'execution_disabled',
      `Execution environment is no longer enabled: this agent's execution target was changed from ${startedTarget ? `"${startedTarget}"` : 'the default'} to "none" after this run started, so this run can no longer use ${input.identifier}. Do not retry it in this run. Tell the user to pick a device or the cloud sandbox in the composer's device switcher and send a new message.`,
      { currentTarget: 'none', identifier: input.identifier, startedTarget },
    );

  const config = withConversationMode(input.chatConfig ?? {}, input.conversationMode);
  const mode = resolveToolMode(config);
  // Stored plugin lists read as current ids, so a run that started before a
  // tool was renamed must compare under the current id too.
  const identifier = normalizeBuiltinToolIdentifier(input.identifier);
  const baseId = normalizeBuiltinToolIdentifier(
    manifestBaseIdentifier(input.manifest ?? { identifier: input.identifier }),
  );
  const denied = getUserDisabledToolIds(input.plugins, config);
  if (denied.includes(identifier) || denied.includes(baseId))
    throw new ToolDispatchRefusedError('tool_disabled', 'Tool is no longer enabled');
  if (
    mode === 'custom' &&
    ![
      ...getOptedInPluginIds(input.plugins),
      ...normalizeBuiltinToolIdentifiers(input.grantedToolIds ?? []),
    ].some((id) => id === baseId || id === identifier)
  )
    throw new ToolDispatchRefusedError('custom_tool_set', 'Tool is outside the custom tool set');
  if (input.manifest && !input.manifest.api.some((api) => api.name === input.apiName))
    throw new ToolDispatchRefusedError('api_unavailable', 'Tool API is no longer available');

  const deviceDependent = isDeviceTool || (isSkillExec && !!input.expectedDeviceId);
  if (!deviceDependent || !input.expectedBinding || !input.currentBinding) return;

  // A device change is a change of the persisted binding since this run
  // started, to somewhere this run is not routed. Everything else is the run
  // following its own plan and must pass: a bound device that is offline
  // (the run degrades to the cloud sandbox and the device runtime answers with
  // its own actionable NO_ACTIVE_DEVICE result), an `auto` pick, a waking
  // managed device, a mid-run `activateDevice`, or the run pinning an unbound
  // topic to the device it is already on.
  const startedOn = bindingDeviceId(input.expectedBinding);
  const boundNow = bindingDeviceId(input.currentBinding);
  const routedTo = input.expectedDeviceId ?? null;
  if (startedOn === boundNow || boundNow === routedTo) return;

  throw new ToolDispatchRefusedError(
    'device_changed',
    `Execution device changed after this run started: this conversation was moved from ${describeDevice(startedOn)} to ${describeDevice(boundNow)}, while this run is still routed to ${describeDevice(routedTo)}. Every ${input.identifier} call in this run will be refused, so do not retry. Tell the user to send a new message — the next run starts on ${describeDevice(boundNow)} — or to move the conversation back to ${describeDevice(startedOn)} in the composer's device switcher.`,
    { boundNow, identifier: input.identifier, routedTo, startedOn },
  );
};

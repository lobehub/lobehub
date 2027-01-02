import type { AgentState } from '@lobechat/agent-runtime';
import type { UIChatMessage } from '@lobechat/types';
import debug from 'debug';

import { isDeviceCapablePlan, isDeviceLockedPlan } from '@/helpers/executionTarget';
import { runMayUseDevice } from '@/server/modules/AgentRuntime/executors/resolveRunActiveDeviceId';

import type { AgentRuntimeServiceContext } from '../types';

const log = debug('lobe-server:agent-runtime-service');

/**
 * Pre-step computation: bind the device a tool of the conversation activated.
 * Follows the front-end computeStepContext pattern — computed at the step boundary, not inside
 * executors. `messages` saves the read when the caller already holds the current rows.
 *
 * Only for a run that may actually touch a device: the executors read the
 * id through the same gate, so binding one here for a forbidden run buys
 * nothing and puts the device's working directory and system info into
 * the prompt variables (`serverCallLlmContextBuilder`).
 *
 * A run whose plan still leaves the device open (unrouted, not locked)
 * keeps the remote-device picker for its whole lifetime, so it must keep
 * following it: re-read on every step and let the latest activation win.
 * Binding only once made every later `activateDevice` report success
 * while local tools stayed on the first device.
 */
export async function bindActivatedDevice(
  deps: Pick<AgentRuntimeServiceContext, 'computeDeviceContext'>,
  state: AgentState,
  messages?: UIChatMessage[],
) {
  const executionPlan = state.plan?.execution;
  const deviceStillSelectable =
    !!executionPlan && isDeviceCapablePlan(executionPlan) && !isDeviceLockedPlan(executionPlan);
  if ((state.binding?.device?.id && !deviceStillSelectable) || !runMayUseDevice(state)) return;

  const deviceContext = await deps.computeDeviceContext(state, messages);
  if (!deviceContext || deviceContext.activeDeviceId === state.binding?.device?.id) return;

  state.binding = {
    ...state.binding,
    device: {
      id: deviceContext.activeDeviceId,
      platform: deviceContext.devicePlatform,
      systemInfo: deviceContext.deviceSystemInfo,
    },
  };
  // Follow the activated device's pool too: a workspace run may activate
  // the caller's personal device, and `resolveRunWorkspaceId` must then
  // address the personal pool. An activation that names no scope (older
  // tool rows) falls back to the run's own scope, never a stale one.
  state.principal = {
    ...state.principal,
    actor: { ...state.principal?.actor, deviceScope: deviceContext.activeDeviceScope },
  };
  log(
    '[%s] Pre-step: device context computed from messages (deviceId: %s)',
    state.operationId,
    deviceContext.activeDeviceId,
  );
}

import {
  buildBrainExecPrompt,
  buildDeviceLoadPrompt,
  buildHeterogeneousSystemPrompt,
} from '@lobechat/heterogeneous-agents';
import { speakingStylePrompt } from '@lobechat/prompts';
import type { DeviceLoad, HeteroBrainExecTarget, HeteroHandTarget } from '@lobechat/types';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';

import type { ExecRunContext } from '../../types';
import { traceHeteroStage } from '../sendTracing';
import type { RunHand } from './handPlacement';
import {
  formatHandWorkspaceContext,
  formatSelectedHandSkillsContext,
  resolveHandWorkspaceInit,
} from './handWorkspaceContext';
import type { PreparedHeteroRun } from './prepare';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';

interface NamedDevice {
  friendlyName?: string | null;
  hostname?: string | null;
}

export const deviceDisplayName = (device: NamedDevice | null | undefined) =>
  device?.friendlyName || device?.hostname || undefined;

/** What the agent is told about the machine it shares, only while that is worth acting on. */
export const describeRunLoad = (
  load: DeviceLoad | undefined,
  device: NamedDevice | null | undefined,
): string | undefined =>
  load && (load.state === 'busy' || load.state === 'overloaded')
    ? buildDeviceLoadPrompt({ ...load, deviceName: deviceDisplayName(device) })
    : undefined;

export interface HandRunRequest {
  brainExec: HeteroBrainExecTarget;
  /** Opens every turn; carries the instructions for an agent that takes no system prompt. */
  context?: string;
  resumeFallbackWorkspaceContext?: string;
  systemPrompt?: string;
  workspaceContext?: string;
}

/**
 * The parts of a device run that change when its commands execute on another
 * machine: where `lh device` points, what the agent is told about both
 * machines, and the other machine's project instructions and skills in place of
 * the ones its own folder would have loaded. Records the Hand on the operation,
 * which is what the load count and the tool bridge read.
 */
export const prepareHandRun = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: {
    agentConfig: ExecRunContext['agentConfig'];
    brain: NamedDevice | null | undefined;
    hand: RunHand;
    heteroType: HeteroDispatchInput['heteroType'];
    prepared: PreparedHeteroRun;
  },
): Promise<HandRunRequest> => {
  const { agentConfig, brain, hand, heteroType, prepared } = params;
  const { device, target } = hand;
  const { credentialRequests, resumeSessionId, selectedSkillIds } = prepared;
  const deviceName = deviceDisplayName(device);

  const heteroHand: HeteroHandTarget = {
    deviceId: target.deviceId,
    ...(target.deviceWorkspaceId ? { deviceWorkspaceId: target.deviceWorkspaceId } : {}),
    mode: 'local-system',
    workingDirectory: target.path,
  };
  const [workspace] = await Promise.all([
    traceHeteroStage('hand workspace_init', () =>
      resolveHandWorkspaceInit({
        cacheKeyPath: target.path,
        device,
        deviceId: target.deviceId,
        deviceModel: new DeviceModel(deps.db, deps.userId, deps.workspaceId),
        deviceWorkspaceId: target.deviceWorkspaceId,
        effectiveCwd: target.path,
        isWaking: false,
        resumeSessionId,
        selectedSkillIds,
        userId: deps.userId,
      }),
    ),
    new AgentOperationModel(deps.db, deps.userId, deps.workspaceId).mergeMetadata(run.operationId, {
      heteroHand,
    }),
  ]);

  const brainExec: HeteroBrainExecTarget = {
    ...(deviceName ? { deviceName } : {}),
    handDeviceId: target.deviceId,
    ...(target.deviceWorkspaceId ? { handDeviceWorkspaceId: target.deviceWorkspaceId } : {}),
    handWorkingDirectory: target.path,
    mode: 'local-system',
  };
  const brainHost = { deviceName: deviceDisplayName(brain) };
  const systemPrompt = buildHeterogeneousSystemPrompt(heteroType, {
    brainExec,
    brainHost,
    credentialRequests,
    speakingStyle: speakingStylePrompt(agentConfig.chatConfig?.speakingStyle),
    systemRole: agentConfig.systemRole,
  });
  const workspaceContext = formatHandWorkspaceContext(workspace, {
    deviceName,
    mode: 'device-exec',
    selectedSkillIds,
  });
  return {
    brainExec,
    context: systemPrompt ? undefined : buildBrainExecPrompt(brainExec, brainHost),
    resumeFallbackWorkspaceContext: workspaceContext,
    systemPrompt,
    workspaceContext: resumeSessionId
      ? formatSelectedHandSkillsContext(workspace, { mode: 'device-exec', selectedSkillIds })
      : workspaceContext,
  };
};

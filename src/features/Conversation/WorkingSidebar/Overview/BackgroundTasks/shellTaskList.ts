import { CloudSandboxIdentifier } from '@lobechat/builtin-tool-cloud-sandbox';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import {
  observeCommandOutput,
  settleShellBackgroundTask,
  type ShellBackgroundTask,
  type ShellCommandObservation,
} from '@lobechat/tool-runtime';

const SHELL_TOOL_IDENTIFIERS = new Set([CloudSandboxIdentifier, LocalSystemIdentifier]);
const SHELL_STATUSES = new Set(['completed', 'failed', 'interrupted', 'running', 'stopped']);

export interface ShellFollowUp {
  at?: number;
  observation: ShellCommandObservation;
}

export type ShellTaskTarget =
  | { kind: 'ipc' }
  | { deviceId: string; kind: 'device'; scope: 'personal' | 'workspace' }
  | { kind: 'sandbox' };

export interface ShellTaskEnvironment {
  isDesktop: boolean;
  localDeviceId?: string;
}

export interface ShellFollowUpMessage {
  createdAt?: unknown;
  plugin?: { apiName?: string; arguments?: string; identifier?: string } | null;
  pluginState?: Record<string, any> | null;
  role?: string;
}

const isRecord = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const toEpoch = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const time = Date.parse(value);
    return Number.isNaN(time) ? undefined : time;
  }
};

const parseArguments = (value: string | undefined): Record<string, unknown> | undefined => {
  if (!value) return;
  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return;
  }
};

export const readShellTask = (value: unknown): ShellBackgroundTask | undefined => {
  if (!isRecord(value) || value.taskType !== 'shell') return;
  if (!isRecord(value.host) || typeof value.host.kind !== 'string') return;
  if (typeof value.taskId !== 'string' || typeof value.startedAt !== 'number') return;
  if (!SHELL_STATUSES.has(value.status)) return;
  return value as ShellBackgroundTask;
};

const readFollowUp = (
  message: ShellFollowUpMessage,
): { observation: ShellCommandObservation; taskId: string } | undefined => {
  const plugin = message.plugin;
  if (message.role !== 'tool' || !plugin?.identifier) return;
  if (!SHELL_TOOL_IDENTIFIERS.has(plugin.identifier)) return;
  if (plugin.apiName !== 'getCommandOutput' && plugin.apiName !== 'killCommand') return;

  const args = parseArguments(plugin.arguments);
  const taskId = args?.shell_id ?? args?.commandId;
  if (typeof taskId !== 'string' || !isRecord(message.pluginState)) return;

  if (plugin.apiName === 'killCommand') {
    return message.pluginState.success === true
      ? { observation: { running: false, stopped: true }, taskId }
      : undefined;
  }

  const observation = observeCommandOutput(message.pluginState);
  return observation ? { observation, taskId } : undefined;
};

export const collectShellFollowUps = (
  messages: readonly ShellFollowUpMessage[],
): Map<string, ShellFollowUp[]> => {
  const followUps = new Map<string, ShellFollowUp[]>();
  for (const message of messages) {
    const followUp = readFollowUp(message);
    if (!followUp) continue;
    const list = followUps.get(followUp.taskId) ?? [];
    list.push({ at: toEpoch(message.createdAt), observation: followUp.observation });
    followUps.set(followUp.taskId, list);
  }
  return followUps;
};

export const settleWithFollowUps = (
  task: ShellBackgroundTask,
  followUps: readonly ShellFollowUp[] | undefined,
): ShellBackgroundTask => {
  let settled = task;
  for (const { at, observation } of followUps ?? []) {
    if (settled.status !== 'running') break;
    settled = settleShellBackgroundTask(settled, observation, at ?? task.startedAt);
  }
  return settled;
};

export const resolveShellTaskTarget = (
  task: ShellBackgroundTask,
  { isDesktop, localDeviceId }: ShellTaskEnvironment,
): ShellTaskTarget | undefined => {
  const { host } = task;
  switch (host.kind) {
    case 'local': {
      if (isDesktop && host.deviceId === localDeviceId) return { kind: 'ipc' };
      return host.deviceId
        ? { deviceId: host.deviceId, kind: 'device', scope: 'personal' }
        : undefined;
    }
    case 'device': {
      if (isDesktop && host.deviceId === localDeviceId) return { kind: 'ipc' };
      return {
        deviceId: host.deviceId,
        kind: 'device',
        scope: host.workspaceId ? 'workspace' : 'personal',
      };
    }
    case 'sandbox': {
      return { kind: 'sandbox' };
    }
  }
};

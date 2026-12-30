import { LocalSystemApiName, LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import type { LobeChatDatabase } from '@lobechat/database';
import type { DeviceToolCallResult } from '@lobechat/device-gateway-client';
import { observeCommandOutput, type ShellCommandObservation } from '@lobechat/tool-runtime';

import { executeAuthorizedDeviceToolCall } from './authorizedToolCall';

const SHELL_CONTROL_TIMEOUT_MS = 15_000;

export type DeviceShellStatusReply =
  | { observation: ShellCommandObservation; status: 'ok' }
  | { error?: string; status: 'unreachable' };

export type DeviceShellKillReply =
  { status: 'ok' } | { error?: string; status: 'failed' | 'unreachable' };

export interface DeviceShellTarget {
  deviceId: string;
  shellId: string;
  userId: string;
  workspaceId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const toShellStatusReply = (result: DeviceToolCallResult): DeviceShellStatusReply => {
  const observation = observeCommandOutput(result.state);
  if (observation) return { observation, status: 'ok' };
  return { error: result.error ?? result.content, status: 'unreachable' };
};

export const toShellKillReply = (result: DeviceToolCallResult): DeviceShellKillReply => {
  if (!isRecord(result.state)) {
    return result.success
      ? { status: 'ok' }
      : { error: result.error ?? result.content, status: 'unreachable' };
  }
  if (result.state.success !== false) return { status: 'ok' };
  const error = typeof result.state.error === 'string' ? result.state.error : result.content;
  return { error, status: 'failed' };
};

const callShellTool = (
  db: LobeChatDatabase,
  { deviceId, userId, workspaceId }: DeviceShellTarget,
  apiName: string,
  args: Record<string, unknown>,
) =>
  executeAuthorizedDeviceToolCall(
    db,
    { deviceId, userId, workspaceId },
    { apiName, arguments: JSON.stringify(args), identifier: LocalSystemIdentifier },
    SHELL_CONTROL_TIMEOUT_MS,
  );

export const readDeviceShellStatus = async (db: LobeChatDatabase, target: DeviceShellTarget) =>
  toShellStatusReply(
    await callShellTool(db, target, LocalSystemApiName.getCommandOutput, {
      shell_id: target.shellId,
      timeout: 0,
    }),
  );

export const killDeviceShell = async (db: LobeChatDatabase, target: DeviceShellTarget) =>
  toShellKillReply(
    await callShellTool(db, target, LocalSystemApiName.killCommand, { shell_id: target.shellId }),
  );

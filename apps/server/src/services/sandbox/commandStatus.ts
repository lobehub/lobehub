import { observeCommandOutput, type ShellCommandObservation } from '@lobechat/tool-runtime';

import type { SandboxService } from './types';

export type SandboxCommandStatusReply =
  | { observation: ShellCommandObservation; status: 'ok' }
  | { error?: string; status: 'failed' }
  | { status: 'unsupported' };

export const readSandboxCommandStatus = async (
  sandbox: Pick<SandboxService, 'callTool' | 'capabilities'>,
  commandId: string,
): Promise<SandboxCommandStatusReply> => {
  if (!sandbox.capabilities.commandOutputPeek) return { status: 'unsupported' };

  const result = await sandbox.callTool('getCommandOutput', { commandId });
  if (result.sessionExpiredAndRecreated) {
    return { observation: { notFound: true, running: false }, status: 'ok' };
  }
  if (!result.success) return { error: result.error?.message, status: 'failed' };

  const observation = observeCommandOutput(result.result);
  return observation ? { observation, status: 'ok' } : { status: 'failed' };
};

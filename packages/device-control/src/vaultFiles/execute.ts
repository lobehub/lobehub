import { runOwnCredentialCommand } from '@lobechat/local-file-shell/shell';

import type { RedeemedOwnCredentialCommand } from '../runCredentials';
import type { ManagedCredentialCommandResult } from '../types';
import { decodeVaultFileWireEntries, type StagedVaultFilesHandle, stageVaultFiles } from './store';

const COMMAND_LEASE_TTL_MS = 60_000;

export interface ExecuteOwnCredentialCommandOptions {
  /** Override `~/.lobehub/vault-files`; Desktop passes Electron's home path. */
  vaultFilesRootDir?: string;
}

/**
 * Execute one redeemed credential command on the requester's own remote device.
 * Any `file` credentials are staged into the protected `0700`/`0600` vault-files
 * directory for the duration of this command only, exposed via safe path env
 * variables, and zero-overwritten + removed in `finally`.
 */
export const executeOwnCredentialCommand = async (
  grant: RedeemedOwnCredentialCommand,
  options: ExecuteOwnCredentialCommandOptions = {},
): Promise<ManagedCredentialCommandResult> => {
  let staged: StagedVaultFilesHandle | undefined;
  try {
    if (grant.files?.length) {
      staged = await stageVaultFiles({
        files: decodeVaultFileWireEntries(grant.files),
        leaseTtlMs: COMMAND_LEASE_TTL_MS,
        rootDir: options.vaultFilesRootDir,
        runId: grant.operationId ?? 'cmd',
      });
    }
    return await runOwnCredentialCommand({
      command: grant.command,
      cwd: grant.cwd,
      env: grant.env,
      ...(staged ? { fileEnv: staged.env } : {}),
      sandbox: grant.sandbox,
      sandboxNetwork: grant.sandboxNetwork,
    });
  } catch {
    return { error: 'Managed credential command unavailable', success: false };
  } finally {
    await staged?.release().catch(() => {});
  }
};

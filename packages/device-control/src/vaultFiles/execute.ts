import { runOwnCredentialCommand } from '@lobechat/local-file-shell/shell';

import type { RedeemedOwnCredentialCommand } from '../runCredentials';
import type { ManagedCredentialCommandResult } from '../types';
import {
  decodeVaultFileWireEntries,
  type StagedVaultFilesHandle,
  stageVaultFiles,
  type VaultFileInput,
} from './store';

const COMMAND_LEASE_TTL_MS = 60_000;
const MIN_FILE_REDACTION_LENGTH = 6;
const MAX_REDACTION_LINES_PER_FILE = 256;

export interface ExecuteOwnCredentialCommandOptions {
  /** Override `~/.lobehub/vault-files`; Desktop passes Electron's home path. */
  vaultFilesRootDir?: string;
}

/**
 * Extract full text and non-trivial lines from staged credential files so
 * stdout/stderr redaction scrubs leaked file secrets (e.g. `cat "$FILE"` or
 * `jq -r .private_key "$FILE"`).
 */
const extractFileRedactionValues = (files: readonly VaultFileInput[]): string[] => {
  const values = new Set<string>();
  for (const file of files) {
    const raw =
      typeof file.content === 'string' ? file.content : Buffer.from(file.content).toString('utf8');
    const trimmed = raw.trim();
    if (trimmed.length >= MIN_FILE_REDACTION_LENGTH) values.add(trimmed);
    let lineCount = 0;
    for (const line of raw.split(/\r?\n/)) {
      const candidate = line.trim();
      if (candidate.length >= MIN_FILE_REDACTION_LENGTH) {
        values.add(candidate);
        lineCount += 1;
        if (lineCount >= MAX_REDACTION_LINES_PER_FILE) break;
      }
    }
  }
  return [...values];
};

/**
 * Execute one redeemed credential command on the requester's own remote device.
 * Any `file` credentials are staged into the protected `0700`/`0600` vault-files
 * directory for the duration of this command only, exposed via safe path env
 * variables, redacted from stdout/stderr, and zero-overwritten + removed in `finally`.
 */
export const executeOwnCredentialCommand = async (
  grant: RedeemedOwnCredentialCommand,
  options: ExecuteOwnCredentialCommandOptions = {},
): Promise<ManagedCredentialCommandResult> => {
  let staged: StagedVaultFilesHandle | undefined;
  let redactValues: string[] | undefined;
  try {
    if (grant.files?.length) {
      const decoded = decodeVaultFileWireEntries(grant.files);
      redactValues = extractFileRedactionValues(decoded);
      staged = await stageVaultFiles({
        files: decoded,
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
      ...(redactValues?.length ? { redactValues } : {}),
      sandbox: grant.sandbox,
      sandboxNetwork: grant.sandboxNetwork,
    });
  } catch {
    return { error: 'Managed credential command unavailable', success: false };
  } finally {
    await staged?.release().catch(() => {});
  }
};

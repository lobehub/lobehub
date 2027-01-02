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

const collectJsonStrings = (value: unknown, out: Set<string>, budget: { left: number }): void => {
  if (budget.left <= 0 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length >= MIN_FILE_REDACTION_LENGTH) {
      out.add(trimmed);
      budget.left -= 1;
    }
    for (const line of value.split(/\r?\n/)) {
      if (budget.left <= 0) break;
      const candidate = line.trim();
      if (candidate.length >= MIN_FILE_REDACTION_LENGTH) {
        out.add(candidate);
        budget.left -= 1;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (budget.left <= 0) break;
      collectJsonStrings(item, out, budget);
    }
    return;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      if (budget.left <= 0) break;
      collectJsonStrings(v, out, budget);
    }
  }
};

/**
 * Extract full text, non-trivial lines, KV values, and JSON string fields from
 * staged credential files so stdout/stderr redaction scrubs leaked file secrets
 * even when a command extracts a single field (e.g. `jq -r .private_key "$FILE"`).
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
        // Also extract RHS of `KEY=VALUE` / `key: value` lines.
        const kv = /^[^=:#\s]+\s*[:=]\s*["']?(.+?)["']?$/.exec(candidate);
        if (kv?.[1] && kv[1].trim().length >= MIN_FILE_REDACTION_LENGTH) {
          values.add(kv[1].trim());
        }
        lineCount += 1;
        if (lineCount >= MAX_REDACTION_LINES_PER_FILE) break;
      }
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        collectJsonStrings(JSON.parse(trimmed), values, { left: MAX_REDACTION_LINES_PER_FILE });
      } catch {
        // Not valid JSON; line-based extraction above still applies.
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

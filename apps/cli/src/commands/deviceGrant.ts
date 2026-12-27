import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

interface GrantOptions {
  expiresIn?: number;
  json?: boolean;
  note?: string;
  workspace: string;
}

const parseHours = (value: string): number => {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new InvalidArgumentError('Expected a positive number of hours.');
  }
  return hours;
};

const fail = (message: string): never => {
  log.error(message);
  return process.exit(1);
};

/**
 * Running commands on a shared workspace device needs approval: the device's
 * enroller and workspace owners may always exec, any other member needs a
 * grant from one of them. These commands manage those grants.
 */
interface ExecGrantRow {
  expiresAt?: Date | string | null;
  grantedBy?: string | null;
  granteeId: string;
  note?: string | null;
  requestedCommand?: string | null;
  /** Absent from servers older than exec requests; every row there is a grant. */
  status?: string;
}

/**
 * Lines for `lh device grants`: effective grants first, then members still
 * waiting for approval, labelled so a request never reads as access.
 */
export const formatExecGrantRows = (rows: ExecGrantRow[]): string[] => {
  const isPending = (r: ExecGrantRow) => r.status === 'pending';
  const granted = rows
    .filter((r) => !isPending(r))
    .map(
      (r) =>
        `${r.granteeId}  ${r.expiresAt ? `until ${new Date(r.expiresAt).toISOString()}` : 'no expiry'}  granted by ${r.grantedBy}${r.note ? `  — ${r.note}` : ''}`,
    );
  const waiting = rows
    .filter(isPending)
    .map(
      (r) =>
        `${r.granteeId}  ${pc.yellow('pending approval')}${r.requestedCommand ? `  — asked to run: ${r.requestedCommand}` : ''}`,
    );
  return [...granted, ...waiting];
};

export function registerDeviceGrantCommands(device: Command) {
  const workspaceOption = ['--workspace <id|slug>', 'Workspace the device belongs to'] as const;

  device
    .command('grant <deviceId> <userId>')
    .description('Allow a workspace member to run commands (lh device exec) on a device')
    .option(
      '--expires-in <hours>',
      'Revoke the grant automatically after this many hours',
      parseHours,
    )
    .option('--note <text>', 'Why this member needs exec, kept with the grant')
    .option('--json', 'Output JSON')
    .requiredOption(...workspaceOption)
    .action(async (deviceId: string, userId: string, options: GrantOptions) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      const expiresAt = options.expiresIn
        ? new Date(Date.now() + options.expiresIn * 3_600_000)
        : undefined;
      try {
        const grant = await client.device.grantDeviceExec.mutate({
          deviceId,
          expiresAt,
          granteeId: userId,
          note: options.note,
        });
        if (options.json) return outputJson(grant);
        console.log(
          `${pc.green('✓')} ${pc.bold(userId)} may run commands on ${pc.bold(deviceId)}${
            expiresAt ? ` until ${expiresAt.toISOString()}` : ' until revoked'
          }.`,
        );
      } catch (error) {
        fail(`Could not grant exec: ${(error as Error).message}`);
      }
    });

  device
    .command('revoke <deviceId> <userId>')
    .description("Withdraw a member's permission to run commands on a device")
    .option('--json', 'Output JSON')
    .requiredOption(...workspaceOption)
    .action(async (deviceId: string, userId: string, options: GrantOptions) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      try {
        const result = await client.device.revokeDeviceExec.mutate({
          deviceId,
          granteeId: userId,
        });
        if (options.json) return outputJson(result);
        console.log(
          result.revoked
            ? `${pc.green('✓')} ${pc.bold(userId)} can no longer run commands on ${pc.bold(deviceId)}.`
            : `${userId} had no active grant on ${deviceId}.`,
        );
      } catch (error) {
        fail(`Could not revoke exec: ${(error as Error).message}`);
      }
    });

  device
    .command('grants <deviceId>')
    .description('List who may run commands on a device besides its owners')
    .option('--json', 'Output JSON')
    .requiredOption(...workspaceOption)
    .action(async (deviceId: string, options: GrantOptions) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      try {
        const rows = await client.device.listDeviceExecGrants.query({ deviceId });
        if (options.json) return outputJson(rows);
        const lines = formatExecGrantRows(rows);
        if (lines.length === 0) return console.log('No active exec grants.');
        for (const line of lines) console.log(line);
      } catch (error) {
        fail(`Could not list exec grants: ${(error as Error).message}`);
      }
    });
}

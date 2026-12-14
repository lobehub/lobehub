import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { outputJson, printTable } from '../utils/format';
import { log } from '../utils/logger';

/** `user:<id>` | `agent:<id>` */
export const parseGrantSubject = (value: string) => {
  const match = /^(user|agent):(.+)$/.exec(value);
  if (!match) throw new InvalidArgumentError('Use user:<id> or agent:<id>.');
  return { subjectId: match[2], subjectType: match[1] as 'agent' | 'user' };
};

/** `7d`, `12h`, `30m`, `90s` → seconds. */
export const parseDuration = (value: string) => {
  const match = /^(\d+)([dhms])$/.exec(value);
  if (!match) throw new InvalidArgumentError('Use a duration like 7d, 12h or 30m.');
  const unit = { d: 86_400, h: 3600, m: 60, s: 1 }[match[2] as 'd' | 'h' | 'm' | 's'];
  return Number(match[1]) * unit;
};

/** `lh device grant | grants | revoke` — workspace owner/admin only (server-enforced). */
export function registerDeviceGrantCommand(device: Command) {
  device
    .command('grant <deviceId>')
    .description('Allow a user or agent to run commands on a workspace device (owner/admin)')
    .requiredOption('--to <subject>', 'user:<id> or agent:<id>', parseGrantSubject)
    .option('--expires <duration>', 'Grant lifetime, e.g. 7d (default 7d, max 30d)', parseDuration)
    .option('--workspace <id|slug>', 'Workspace context')
    .option('--json', 'Output JSON')
    .action(
      async (
        deviceId: string,
        options: {
          expires?: number;
          json?: boolean;
          to: { subjectId: string; subjectType: 'agent' | 'user' };
          workspace?: string;
        },
      ) => {
        const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
        const grant = await client.device.createExecGrant.mutate({
          deviceId,
          subjectId: options.to.subjectId,
          subjectType: options.to.subjectType,
          ttlSeconds: options.expires,
        });
        if (options.json) return outputJson(grant);
        console.log(
          `${pc.green('✓')} Granted ${options.to.subjectType}:${options.to.subjectId} exec on ${pc.bold(deviceId)} until ${new Date(grant.expiresAt).toLocaleString()} (id ${grant.id})`,
        );
      },
    );

  device
    .command('grants')
    .description('List active exec grants in the workspace (owner/admin)')
    .option('--all', 'Include revoked grants')
    .option('--workspace <id|slug>', 'Workspace context')
    .option('--json', 'Output JSON')
    .action(async (options: { all?: boolean; json?: boolean; workspace?: string }) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      const rows = await client.device.listExecGrants.query({ includeInactive: options.all });
      if (options.json) return outputJson(rows);
      if (rows.length === 0) return console.log('No exec grants.');
      printTable(
        rows.map((r: any) => [
          r.id,
          r.clientDeviceId,
          `${r.subjectType}:${r.subjectId}`,
          r.status,
          new Date(r.expiresAt).toLocaleString(),
        ]),
        ['ID', 'DEVICE', 'SUBJECT', 'STATUS', 'EXPIRES'],
      );
    });

  device
    .command('revoke <grantId>')
    .description('Revoke an exec grant; tokens already issued expire within 60s (owner/admin)')
    .option('--reason <text>', 'Why it was revoked')
    .option('--workspace <id|slug>', 'Workspace context')
    .action(async (grantId: string, options: { reason?: string; workspace?: string }) => {
      const client = await getTrpcClient(await resolveWorkspaceRef(options.workspace));
      try {
        await client.device.revokeExecGrant.mutate({ id: grantId, reason: options.reason });
        console.log(`${pc.green('✓')} Revoked grant ${pc.bold(grantId)}`);
      } catch (e) {
        log.error(`Failed to revoke: ${(e as Error).message}`);
        process.exit(1);
      }
    });
}

import { setTimeout as sleep } from 'node:timers/promises';

import { isManagedCloudDevice, type ManagedDevicePhase } from '@lobechat/types';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getPersonalTrpcClient, getTrpcClient } from '../api/client';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

/** How often `wake` asks the device list whether the device is online. */
export const WAKE_POLL_INTERVAL_MS = 3000;

/** A cloud device can take up to two minutes to start. */
const DEFAULT_WAKE_TIMEOUT_SECONDS = 120;

/** Phases from which the provider cannot bring a cloud device online. */
const UNWAKEABLE_PHASES: readonly ManagedDevicePhase[] = ['deleting', 'failed'];

/**
 * The codes `device.wakeManagedDevice` answers when the user can act on the
 * refusal (`MANAGED_DEVICE_WAKE_REFUSAL_MESSAGES` on the server).
 */
const REFUSAL_MESSAGES: Record<string, string> = {
  MANAGED_DEVICE_FUNDS_EXHAUSTED:
    'No cloud machine runtime left. Upgrade your plan or add balance to wake this machine.',
  MANAGED_DEVICE_QUOTA_EXCEEDED:
    'Your plan runs no more cloud machines at once. Let another machine sleep first.',
};

export type WakeStatus = 'already_online' | 'online' | 'starting';

export interface WakeableDeviceRow {
  deviceId: string;
  identitySource?: string | null;
  managedPhase?: ManagedDevicePhase;
  online?: boolean;
  scope?: string;
}

interface WakeOptions {
  json?: boolean;
  timeout: number;
  wait: boolean;
  workspace?: string;
}

const parseTimeout = (value: string): number => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError('Expected a positive number of seconds.');
  }
  return seconds;
};

const fail = (message: string) => {
  log.error(message);
  process.exit(1);
};

/**
 * Wakes a sleeping managed cloud device and optionally polls `listDevices` until
 * it comes online. Shared by `lh device wake` and `lh agent run --device`.
 */
export async function wakeManagedDeviceAndWait(params: {
  client: Awaited<ReturnType<typeof getTrpcClient>>;
  deviceId: string;
  listDevices: () => Promise<WakeableDeviceRow[]>;
  onWaking?: () => void;
  row: WakeableDeviceRow;
  timeoutSeconds?: number;
  wait?: boolean;
  workspaceRef?: Awaited<ReturnType<typeof resolveWorkspaceRef>>;
}): Promise<{ ok: true; status: WakeStatus } | { error: string; ok: false; status?: 'starting' }> {
  const { client, deviceId, listDevices, onWaking, row } = params;
  const wait = params.wait ?? true;
  const timeoutSeconds = params.timeoutSeconds ?? DEFAULT_WAKE_TIMEOUT_SECONDS;

  if (row.online) return { ok: true, status: 'already_online' };

  if (!isManagedCloudDevice(row)) {
    return {
      error: `"${deviceId}" is not a cloud device, so it cannot be woken remotely. Open the LobeHub desktop app or run 'lh connect' on that machine.`,
      ok: false,
    };
  }

  if (row.managedPhase && UNWAKEABLE_PHASES.includes(row.managedPhase)) {
    return {
      error: `Cloud device "${deviceId}" is ${row.managedPhase} and cannot be woken.`,
      ok: false,
    };
  }

  // A personal row listed under a workspace context is only accepted
  // without the workspace header, so route the write by the row's scope.
  const wakeClient =
    row.scope !== 'workspace' && resolveWorkspaceId(params.workspaceRef)
      ? await getPersonalTrpcClient()
      : client;

  try {
    await wakeClient.device.wakeManagedDevice.mutate({ deviceId });
  } catch (error) {
    const message = (error as Error).message;
    return {
      error: REFUSAL_MESSAGES[message] ?? `Could not wake "${deviceId}": ${message}`,
      ok: false,
    };
  }

  if (!wait) return { ok: true, status: 'starting' };

  onWaking?.();

  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    await sleep(WAKE_POLL_INTERVAL_MS);
    let rows: WakeableDeviceRow[] | undefined;
    try {
      rows = await listDevices();
    } catch (error) {
      // The wake was accepted; a passing refresh failure is one missed poll.
      log.debug(`device list refresh failed: ${(error as Error).message}`);
    }
    if (rows?.some((d) => d.deviceId === deviceId && d.online)) {
      return { ok: true, status: 'online' };
    }
  }

  return {
    error: `"${deviceId}" accepted the wake but is not online after ${timeoutSeconds}s. It may still be starting: check 'lh device list', or rerun with a longer --timeout.`,
    ok: false,
    status: 'starting',
  };
}

export function registerDeviceWakeCommand(device: Command) {
  device
    .command('wake <deviceId>')
    .description('Start a sleeping cloud device and wait until it is online')
    .option('--no-wait', 'Return once the wake is accepted, without waiting for the device')
    .option(
      '--timeout <seconds>',
      'Seconds to wait for the device to come online',
      parseTimeout,
      DEFAULT_WAKE_TIMEOUT_SECONDS,
    )
    .option('--json', 'Output JSON: { deviceId, status }')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .action(async (deviceId: string, options: WakeOptions) => {
      const workspaceRef = await resolveWorkspaceRef(options.workspace);
      const client = await getTrpcClient(workspaceRef);

      // The list carries the row's scope, kind and phase. With --workspace the
      // caller asked for the workspace pool only, as `list` and `delete` do.
      const listDevices = async (): Promise<WakeableDeviceRow[]> => {
        const all = (await client.device.listDevices.query()) as WakeableDeviceRow[];
        return options.workspace ? all.filter((d) => d.scope === 'workspace') : all;
      };

      const row = (await listDevices()).find((d) => d.deviceId === deviceId);
      if (!row) {
        return fail(
          `Device "${deviceId}" was not found. Run 'lh device list' to see available devices.`,
        );
      }

      const report = (status: WakeStatus, message: string) => {
        if (options.json) outputJson({ deviceId, status });
        else console.log(message);
      };

      const result = await wakeManagedDeviceAndWait({
        client,
        deviceId,
        listDevices,
        onWaking: () => {
          if (!options.json) console.log(pc.dim(`Waking ${deviceId}…`));
        },
        row,
        timeoutSeconds: options.timeout,
        wait: options.wait,
        workspaceRef,
      });

      if (!result.ok) {
        if (options.json && result.status === 'starting') {
          outputJson({ deviceId, status: 'starting' });
        }
        return fail(result.error);
      }

      if (result.status === 'already_online') {
        return report('already_online', `${pc.green('✓')} ${pc.bold(deviceId)} is already online.`);
      }
      if (result.status === 'starting') {
        return report(
          'starting',
          `${pc.green('✓')} Asked ${pc.bold(deviceId)} to start. Run 'lh device list' to see when it is online.`,
        );
      }
      return report('online', `${pc.green('✓')} ${pc.bold(deviceId)} is online.`);
    });
}

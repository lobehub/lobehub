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

type WakeStatus = 'already_online' | 'online' | 'starting';

interface DeviceRow {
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const fail = (message: string) => {
  log.error(message);
  process.exit(1);
};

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
      const listDevices = async (): Promise<DeviceRow[]> => {
        const all = (await client.device.listDevices.query()) as DeviceRow[];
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

      if (row.online) {
        return report('already_online', `${pc.green('✓')} ${pc.bold(deviceId)} is already online.`);
      }

      if (!isManagedCloudDevice(row)) {
        return fail(
          `"${deviceId}" is not a cloud device, so it cannot be woken remotely. Open the LobeHub desktop app or run 'lh connect' on that machine.`,
        );
      }

      if (row.managedPhase && UNWAKEABLE_PHASES.includes(row.managedPhase)) {
        return fail(`Cloud device "${deviceId}" is ${row.managedPhase} and cannot be woken.`);
      }

      // A personal row listed under a workspace context is only accepted
      // without the workspace header, so route the write by the row's scope.
      const wakeClient =
        row.scope !== 'workspace' && resolveWorkspaceId(workspaceRef)
          ? await getPersonalTrpcClient()
          : client;

      try {
        await wakeClient.device.wakeManagedDevice.mutate({ deviceId });
      } catch (error) {
        const message = (error as Error).message;
        return fail(REFUSAL_MESSAGES[message] ?? `Could not wake "${deviceId}": ${message}`);
      }

      if (!options.wait) {
        return report(
          'starting',
          `${pc.green('✓')} Asked ${pc.bold(deviceId)} to start. Run 'lh device list' to see when it is online.`,
        );
      }

      if (!options.json) console.log(pc.dim(`Waking ${deviceId}…`));

      const deadline = Date.now() + options.timeout * 1000;
      while (Date.now() < deadline) {
        await sleep(WAKE_POLL_INTERVAL_MS);
        let rows: DeviceRow[] | undefined;
        try {
          rows = await listDevices();
        } catch (error) {
          // The wake was accepted; a passing refresh failure is one missed poll.
          log.debug(`device list refresh failed: ${(error as Error).message}`);
        }
        if (rows?.some((d) => d.deviceId === deviceId && d.online)) {
          return report('online', `${pc.green('✓')} ${pc.bold(deviceId)} is online.`);
        }
      }

      if (options.json) outputJson({ deviceId, status: 'starting' });
      fail(
        `"${deviceId}" accepted the wake but is not online after ${options.timeout}s. It may still be starting: check 'lh device list', or rerun with a longer --timeout.`,
      );
    });
}

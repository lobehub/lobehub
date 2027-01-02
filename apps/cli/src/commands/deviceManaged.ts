import crypto from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  type CloudDeviceOptionsData,
  type CloudDeviceResizeOptionsData,
  isManagedCloudDevice,
  type ManagedDeviceCliScope,
  type ManagedDeviceCustomLimits,
  type ManagedDeviceSizePreset,
} from '@lobechat/types';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getPersonalTrpcClient, getTrpcClient } from '../api/client';
import { getManagedDeviceApi, getPersonalManagedDeviceApi } from '../api/managedDevice';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { confirm, outputJson, printTable } from '../utils/format';
import { log } from '../utils/logger';
import { WAKE_POLL_INTERVAL_MS } from './deviceWake';

const DEFAULT_CREATE_TIMEOUT_SECONDS = 180;
const ELASTIC_DEVICE_CLASS = 'linux-elastic';
const SIZE_PRESETS: readonly ManagedDeviceSizePreset[] = ['small', 'medium', 'large'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KNOWN_ERROR_MESSAGES: Record<string, string> = {
  MANAGED_DEVICE_CODING_PLAN_LOCKED:
    'This cloud device belongs to a coding plan and can only be resized by changing the plan tier.',
  MANAGED_DEVICE_DISABLED: 'Managed cloud devices are not enabled for this account or plan.',
  MANAGED_DEVICE_FUNDS_EXHAUSTED:
    'No cloud device runtime funds left. Upgrade your plan or add balance first.',
  MANAGED_DEVICE_QUOTA_EXCEEDED:
    'Cloud device quota exceeded. Delete or suspend an existing cloud device, or upgrade your plan.',
  MANAGED_DEVICE_STORAGE_FUNDS_EXHAUSTED:
    'Insufficient balance for extra cloud device disk storage. Add balance and try again.',
  MANAGED_DEVICE_STORAGE_TOTAL_EXCEEDED:
    'Requested disk size exceeds the total storage cap allowed by your plan.',
  MANAGED_DEVICE_UNAVAILABLE: 'Managed cloud devices are currently unavailable on this server.',
};

interface DeviceRow {
  deviceId: string;
  friendlyName?: string;
  identitySource?: string | null;
  online?: boolean;
  scope?: string;
}

interface CreateOptions {
  class?: string;
  cpu?: string;
  json?: boolean;
  memory?: string;
  name?: string;
  requestId?: string;
  size?: string;
  storage?: string;
  timeout: number;
  visibility?: string;
  wait: boolean;
  workspace?: string;
  yes?: boolean;
}

interface ResizeOptions {
  cpu?: string;
  json?: boolean;
  memory?: string;
  size?: string;
  storage?: string;
  workspace?: string;
  yes?: boolean;
}

interface OptionsCmdOptions {
  json?: boolean;
  workspace?: string;
}

const fail = (message: string): never => {
  log.error(message);
  process.exit(1);
  throw new Error(message);
};

const parseTimeout = (value: string): number => {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new InvalidArgumentError('Expected a positive number of seconds.');
  }
  return seconds;
};

/** Normalize `--cpu`: accepts positive numbers (`4`, `2.5`) or millicores (`4000m`). */
export const normalizeCpuQuantity = (raw: string): string => {
  const v = raw.trim();
  if (/^\d+(?:\.\d+)?$/.test(v) && Number(v) > 0) return v;
  if (/^\d+m$/.test(v) && Number.parseInt(v, 10) > 0) return v;
  throw new Error(`Invalid --cpu value "${raw}". Use cores (e.g. 4) or millicores (e.g. 4000m).`);
};

/**
 * Normalize `--memory`: plain positive numbers are treated as MiB (`4096` -> `4096Mi`),
 * and unit-suffixed values (`4Gi`, `4G`, `8192Mi`, `8192M`) are normalized to Kubernetes quantities.
 */
export const normalizeMemoryQuantity = (raw: string): string => {
  const v = raw.trim();
  if (/^\d+$/.test(v) && Number(v) > 0) return `${v}Mi`;
  const m = /^(\d+(?:\.\d+)?)\s*(gi|gib|g|mi|mib|m)$/i.exec(v);
  if (!m || Number(m[1]) <= 0) {
    throw new Error(`Invalid --memory value "${raw}". Examples: 4096, 4096Mi, 8Gi.`);
  }
  const unit = m[2].toLowerCase();
  if (unit === 'gi' || unit === 'gib' || unit === 'g') {
    const n = Number(m[1]);
    return Number.isInteger(n) ? `${n}Gi` : `${Math.round(n * 1024)}Mi`;
  }
  return `${Math.round(Number(m[1]))}Mi`;
};

/** Parse `--storage`: accepts GiB integer (`60`, `60Gi`, `60G`). */
export const parseStorageGiB = (raw: string): number => {
  const v = raw.trim();
  const m = /^(\d+)\s*(?:gi|gib|g)?$/i.exec(v);
  if (!m) {
    throw new Error(
      `Invalid --storage value "${raw}". Specify disk size in GiB (e.g. 60 or 60Gi).`,
    );
  }
  const gib = Number.parseInt(m[1], 10);
  if (!Number.isInteger(gib) || gib < 1) {
    throw new Error(`Invalid --storage value "${raw}". Expected a positive integer in GiB.`);
  }
  return gib;
};

const parseSizePreset = (raw: string): ManagedDeviceSizePreset => {
  const lower = raw.trim().toLowerCase();
  if ((SIZE_PRESETS as readonly string[]).includes(lower)) {
    return lower as ManagedDeviceSizePreset;
  }
  throw new Error(`Invalid --size "${raw}". Choose one of: ${SIZE_PRESETS.join(', ')}.`);
};

const parseMemoryGiBFromQuantity = (qty: string): number => {
  if (qty.endsWith('Gi')) return Number(qty.slice(0, -2));
  if (qty.endsWith('Mi')) return Number(qty.slice(0, -2)) / 1024;
  return 0;
};

/** Estimate the base included disk (GiB) for a target preset or custom spec from server presets. */
const includedStorageGiBFor = (
  presets: CloudDeviceResizeOptionsData['presets'],
  size: ManagedDeviceSizePreset | undefined,
  limits: ManagedDeviceCustomLimits | undefined,
): number => {
  if (size) {
    const preset = presets.find((p) => p.id === size);
    if (preset) return preset.storageGiB;
  }
  if (limits) {
    const memGiB = parseMemoryGiBFromQuantity(limits.memory);
    const matching = presets.find((p) => p.memoryGiB >= memGiB) ?? presets.at(-1);
    if (matching) return matching.storageGiB;
  }
  return presets[0]?.storageGiB ?? 20;
};

const formatCloudError = (error: unknown, requestId?: string): string => {
  const message = (error as Error).message || String(error);
  if (message === 'MANAGED_DEVICE_CREATE_TIMEOUT' && requestId) {
    return `Creation timed out waiting for the cloud provider. The device may still be provisioning; retry safely with --request-id ${requestId} or check 'lh device list'.`;
  }
  if (message === 'MANAGED_DEVICE_RESIZE_TIMEOUT') {
    return 'Resize timed out waiting for the cloud provider. Check the device status before retrying.';
  }
  return KNOWN_ERROR_MESSAGES[message] ?? message;
};

const pickDefaultDeviceClass = (
  optionsData: CloudDeviceOptionsData | undefined,
  hasCustomOrSize: boolean,
): string => {
  const classes = optionsData?.deviceClasses ?? [];
  const elastic = classes.find((c) => c.name === ELASTIC_DEVICE_CLASS && c.allowed);
  if (hasCustomOrSize) {
    if (elastic) return elastic.name;
    const anyElastic = classes.find((c) => c.name === ELASTIC_DEVICE_CLASS);
    return anyElastic?.name ?? ELASTIC_DEVICE_CLASS;
  }
  if (elastic) return elastic.name;
  const firstAllowed = classes.find((c) => c.allowed);
  return firstAllowed?.name ?? classes[0]?.name ?? ELASTIC_DEVICE_CLASS;
};

const pickDefaultSize = (
  optionsData: CloudDeviceOptionsData | undefined,
): ManagedDeviceSizePreset | undefined => {
  const presets = optionsData?.compute?.presets;
  if (!presets?.length) return undefined;
  return (presets.find((p) => p.allowed) ?? presets[0])?.id;
};

export function registerDeviceManagedCommands(device: Command) {
  // ── create ────────────────────────────────────────────

  device
    .command('create')
    .description('Create a managed cloud device')
    .option('--name <displayName>', 'Display name for the cloud device')
    .option(
      '--class <deviceClass>',
      'Cloud device class (defaults to linux-elastic or first allowed)',
    )
    .option('--size <preset>', 'Compute size preset: small, medium, or large')
    .option('--cpu <cores>', 'Custom CPU cores (e.g. 4 or 4000m); requires --memory')
    .option('--memory <size>', 'Custom memory (e.g. 4096, 4096Mi, 8Gi); requires --cpu')
    .option(
      '--storage <size>',
      'Target disk size in GiB (e.g. 60 or 60Gi); extra disk requires --yes',
    )
    .option('--workspace <id|slug>', 'Create the cloud device inside this workspace')
    .option(
      '--visibility <visibility>',
      'Workspace device visibility: public or private (default: public)',
    )
    .option('--request-id <uuid>', 'Idempotency UUID (reuse on timeout retries)')
    .option('--no-wait', 'Return immediately once creation is accepted without waiting for online')
    .option(
      '--timeout <seconds>',
      'Seconds to wait for the device to come online',
      parseTimeout,
      DEFAULT_CREATE_TIMEOUT_SECONDS,
    )
    .option('-y, --yes', 'Confirm extra billed disk expansion automatically without prompting')
    .option('--json', 'Output JSON')
    .action(async (options: CreateOptions) => {
      let requestId = options.requestId;
      try {
        const hasCpu = options.cpu !== undefined;
        const hasMemory = options.memory !== undefined;
        if (hasCpu !== hasMemory) {
          return fail('Specify both --cpu and --memory together for custom compute limits.');
        }
        if (options.size && (hasCpu || hasMemory)) {
          return fail('Specify either --size or --cpu/--memory, not both.');
        }

        const size = options.size ? parseSizePreset(options.size) : undefined;
        const limits: ManagedDeviceCustomLimits | undefined =
          hasCpu && hasMemory
            ? {
                cpu: normalizeCpuQuantity(options.cpu!),
                memory: normalizeMemoryQuantity(options.memory!),
              }
            : undefined;
        const storageGiB = options.storage ? parseStorageGiB(options.storage) : undefined;

        if (
          options.visibility &&
          options.visibility !== 'public' &&
          options.visibility !== 'private'
        ) {
          return fail('Invalid --visibility value. Choose "public" or "private".');
        }
        if (options.visibility && !options.workspace) {
          return fail('--visibility only applies when creating a workspace device (--workspace).');
        }
        if (options.requestId && !UUID_RE.test(options.requestId)) {
          return fail('Invalid --request-id. Expected a UUID.');
        }

        const scope: ManagedDeviceCliScope = options.workspace ? 'workspace' : 'personal';
        const workspaceRef = options.workspace
          ? await resolveWorkspaceRef(options.workspace)
          : undefined;
        const managedApi =
          scope === 'workspace'
            ? await getManagedDeviceApi(workspaceRef)
            : await getPersonalManagedDeviceApi();
        const trpcClient =
          scope === 'workspace' ? await getTrpcClient(workspaceRef) : await getPersonalTrpcClient();

        // Fetch options when auto-filling name/class/size or checking included storage.
        let optsData: CloudDeviceOptionsData | undefined;
        const needsOptions =
          !options.name || !options.class || (!size && !limits) || storageGiB !== undefined;
        if (needsOptions) {
          const res = await managedApi.getCloudDeviceOptions.query({ scope });
          if (!res.available) {
            return fail(KNOWN_ERROR_MESSAGES.MANAGED_DEVICE_UNAVAILABLE);
          }
          optsData = res.data;
        }

        const deviceClass =
          options.class?.trim() || pickDefaultDeviceClass(optsData, Boolean(size || limits));
        const displayName =
          options.name?.trim() || `Cloud Device #${optsData?.nextDeviceNumber ?? 1}`;
        const effectiveSize =
          size ??
          (!limits && deviceClass === ELASTIC_DEVICE_CLASS ? pickDefaultSize(optsData) : undefined);

        // `createCloudDevice` enforces extraManagedDeviceStorageGiB(limits) === 0;
        // extra disk is applied immediately via `resizeCloudDevice` when confirmed.
        const includedGiB = includedStorageGiBFor(
          optsData?.compute?.presets ?? [],
          effectiveSize,
          limits,
        );
        const needsDiskResize = storageGiB !== undefined && storageGiB > includedGiB;
        if (needsDiskResize && !options.yes) {
          if (options.json) {
            return fail(
              `Requested --storage ${storageGiB}Gi exceeds the included ${includedGiB}Gi disk. Re-run with --yes to confirm extra billed storage, or resize after creation with 'lh device resize <deviceId> --storage ${storageGiB}Gi'.`,
            );
          }
          const ok = await confirm(
            `Requested ${storageGiB} GiB disk exceeds included ${includedGiB} GiB (+${storageGiB - includedGiB} GiB billed separately). Continue and expand disk after creation?`,
          );
          if (!ok) return;
        }

        requestId = options.requestId ?? crypto.randomUUID();
        const created = await managedApi.createCloudDevice.mutate({
          deviceClass,
          displayName,
          ...(limits ? { limits } : {}),
          requestId,
          scope,
          ...(effectiveSize ? { size: effectiveSize } : {}),
          ...(scope === 'workspace'
            ? { visibility: (options.visibility as 'private' | 'public' | undefined) ?? 'public' }
            : {}),
        });

        const { deviceId, friendlyName } = created.data;
        let resizedLimits: Record<string, string> | undefined;

        if (needsDiskResize && storageGiB !== undefined) {
          const resizeOpts = await managedApi.getCloudDeviceResizeOptions.query({
            deviceId,
            scope,
          });
          const baseGiB = includedStorageGiBFor(resizeOpts.data.presets, effectiveSize, limits);
          const extraStorageGiB = Math.max(0, storageGiB - baseGiB);
          const resized = await managedApi.resizeCloudDevice.mutate({
            deviceId,
            extraStorageGiB,
            ...(limits
              ? { limits }
              : { size: effectiveSize ?? resizeOpts.data.current.preset ?? 'small' }),
            scope,
            storageGiB,
          });
          resizedLimits = resized.data.limits;
        }

        let status: 'online' | 'provisioning' = 'provisioning';
        if (options.wait) {
          if (!options.json)
            console.log(pc.dim(`Waiting for ${friendlyName} (${deviceId}) to come online…`));
          const deadline = Date.now() + options.timeout * 1000;
          while (Date.now() < deadline) {
            let rows: DeviceRow[] | undefined;
            try {
              rows = (await trpcClient.device.listDevices.query()) as DeviceRow[];
            } catch (err) {
              log.debug(`device list poll failed: ${(err as Error).message}`);
            }
            if (rows?.some((d) => d.deviceId === deviceId && d.online)) {
              status = 'online';
              break;
            }
            await sleep(WAKE_POLL_INTERVAL_MS);
          }
          if (status !== 'online') {
            if (options.json) {
              outputJson({
                deviceClass,
                deviceId,
                friendlyName,
                ...(resizedLimits ? { limits: resizedLimits } : {}),
                requestId,
                scope,
                status,
              });
            }
            return fail(
              `Created "${friendlyName}" (${deviceId}), but it is not online after ${options.timeout}s. Check 'lh device list' or wake it with 'lh device wake ${deviceId}'.`,
            );
          }
        }

        if (options.json) {
          outputJson({
            deviceClass,
            deviceId,
            friendlyName,
            ...(resizedLimits ? { limits: resizedLimits } : {}),
            requestId,
            scope,
            ...(effectiveSize ? { size: effectiveSize } : {}),
            status,
          });
          return;
        }

        const specSummary = effectiveSize
          ? effectiveSize
          : limits
            ? `${limits.cpu} CPU / ${limits.memory}`
            : deviceClass;
        const diskSummary = needsDiskResize && storageGiB ? ` · ${storageGiB}Gi disk` : '';
        console.log(
          `${pc.green('✓')} Created ${pc.bold(friendlyName)} (${deviceId}) · ${specSummary}${diskSummary} · ${status}`,
        );
      } catch (error) {
        return fail(formatCloudError(error, requestId));
      }
    });

  // ── resize ────────────────────────────────────────────

  device
    .command('resize <deviceId>')
    .description('Resize a managed cloud device (CPU, memory, or disk)')
    .option('--size <preset>', 'Compute size preset: small, medium, or large')
    .option('--cpu <cores>', 'Custom CPU cores (e.g. 4 or 4000m); requires --memory')
    .option('--memory <size>', 'Custom memory (e.g. 4096, 4096Mi, 8Gi); requires --cpu')
    .option('--storage <size>', 'Grow whole disk to this size in GiB (e.g. 60 or 60Gi)')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .option('-y, --yes', 'Confirm extra billed disk storage without prompting')
    .option('--json', 'Output JSON')
    .action(async (deviceId: string, options: ResizeOptions) => {
      try {
        const hasCpu = options.cpu !== undefined;
        const hasMemory = options.memory !== undefined;
        if (hasCpu !== hasMemory) {
          return fail('Specify both --cpu and --memory together for custom compute limits.');
        }
        if (options.size && (hasCpu || hasMemory)) {
          return fail('Specify either --size or --cpu/--memory, not both.');
        }
        if (!options.size && !hasCpu && !options.storage) {
          return fail('Specify at least one of --size, --cpu/--memory, or --storage.');
        }

        const size = options.size ? parseSizePreset(options.size) : undefined;
        let limits: ManagedDeviceCustomLimits | undefined =
          hasCpu && hasMemory
            ? {
                cpu: normalizeCpuQuantity(options.cpu!),
                memory: normalizeMemoryQuantity(options.memory!),
              }
            : undefined;
        const storageGiB = options.storage ? parseStorageGiB(options.storage) : undefined;

        const workspaceRef = await resolveWorkspaceRef(options.workspace);
        const listClient = await getTrpcClient(workspaceRef);
        const all = (await listClient.device.listDevices.query()) as DeviceRow[];
        const rows = options.workspace ? all.filter((d) => d.scope === 'workspace') : all;
        const row = rows.find((d) => d.deviceId === deviceId);
        if (!row) {
          return fail(
            `Device "${deviceId}" was not found. Run 'lh device list' to see available devices.`,
          );
        }
        if (!isManagedCloudDevice(row)) {
          return fail(`"${deviceId}" is not a managed cloud device and cannot be resized.`);
        }

        const scope: ManagedDeviceCliScope = row.scope === 'workspace' ? 'workspace' : 'personal';
        const managedApi =
          scope === 'workspace'
            ? await getManagedDeviceApi(workspaceRef)
            : resolveWorkspaceId(workspaceRef)
              ? await getPersonalManagedDeviceApi()
              : await getManagedDeviceApi();

        const resizeOpts = await managedApi.getCloudDeviceResizeOptions.query({ deviceId, scope });
        if (resizeOpts.data.codingPlanLocked) {
          return fail(KNOWN_ERROR_MESSAGES.MANAGED_DEVICE_CODING_PLAN_LOCKED);
        }

        const { current, presets, storage } = resizeOpts.data;
        let effectiveSize = size;
        if (!effectiveSize && !limits) {
          // Disk-only resize: preserve current compute spec.
          if (current.preset) {
            effectiveSize = current.preset;
          } else {
            limits = {
              cpu: String(current.cpuCores),
              memory: `${current.memoryGiB}Gi`,
            };
          }
        }

        let extraStorageGiB: number | undefined;
        if (storageGiB !== undefined) {
          if (storageGiB > storage.maxGiB) {
            return fail(
              `Requested --storage ${storageGiB}Gi exceeds the plan cap of ${storage.maxGiB}Gi.`,
            );
          }
          const includedGiB = includedStorageGiBFor(presets, effectiveSize, limits);
          extraStorageGiB = Math.max(0, storageGiB - includedGiB);
          if (extraStorageGiB > 0 && !options.yes) {
            if (options.json) {
              return fail(
                `Requested --storage ${storageGiB}Gi adds ${extraStorageGiB}Gi of billed extra storage (included: ${includedGiB}Gi). Re-run with --yes to confirm.`,
              );
            }
            const ok = await confirm(
              `Grow disk to ${storageGiB} GiB (+${extraStorageGiB} GiB extra storage billed separately)?`,
            );
            if (!ok) return;
          }
        }

        const res = await managedApi.resizeCloudDevice.mutate({
          deviceId,
          ...(extraStorageGiB !== undefined ? { extraStorageGiB } : {}),
          ...(limits ? { limits } : { size: effectiveSize }),
          scope,
          ...(storageGiB !== undefined ? { storageGiB } : {}),
        });

        if (options.json) {
          outputJson(res.data);
          return;
        }

        const limitsSummary = Object.entries(res.data.limits)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        console.log(
          `${pc.green('✓')} Resized ${pc.bold(row.friendlyName || deviceId)} (${deviceId})${limitsSummary ? ` · ${limitsSummary}` : ''}`,
        );
      } catch (error) {
        return fail(formatCloudError(error));
      }
    });

  // ── options ───────────────────────────────────────────

  device
    .command('options')
    .description('Show available managed cloud device sizes, classes, and quota')
    .option('--workspace <id|slug>', 'Inspect options for this workspace instead of personal scope')
    .option('--json', 'Output JSON')
    .action(async (options: OptionsCmdOptions) => {
      try {
        const scope: ManagedDeviceCliScope = options.workspace ? 'workspace' : 'personal';
        const workspaceRef = options.workspace
          ? await resolveWorkspaceRef(options.workspace)
          : undefined;
        const managedApi =
          scope === 'workspace'
            ? await getManagedDeviceApi(workspaceRef)
            : await getPersonalManagedDeviceApi();

        const res = await managedApi.getCloudDeviceOptions.query({ scope });
        if (options.json) {
          outputJson(res);
          return;
        }
        if (!res.available || !res.data) {
          console.log(KNOWN_ERROR_MESSAGES.MANAGED_DEVICE_UNAVAILABLE);
          return;
        }

        const { canCreate, compute, deviceClasses, fundsExhausted, nextDeviceNumber } = res.data;
        console.log(
          `Scope: ${pc.bold(scope)} · Can create: ${canCreate ? pc.green('yes') : pc.red('no')}${fundsExhausted ? pc.yellow(' (funds exhausted)') : ''} · Next #: ${nextDeviceNumber}`,
        );
        if (compute?.presets?.length) {
          printTable(
            compute.presets.map((p) => [
              p.id,
              `${p.cpuCores}`,
              `${p.memoryGiB}Gi`,
              `${p.storageGiB}Gi`,
              `${p.hourlyUsd.toFixed(3)}/h`,
              p.allowed ? pc.green('yes') : pc.dim(p.reasons.join('; ') || 'no'),
            ]),
            ['PRESET', 'CPU', 'MEMORY', 'DISK', 'HOURLY', 'ALLOWED'],
          );
          const b = compute.customBounds;
          console.log(
            pc.dim(
              `Custom bounds: CPU ${b.minCpu}-${b.maxCpu}, Memory ${b.minMemoryGiB}-${b.maxMemoryGiB}Gi`,
            ),
          );
        } else if (deviceClasses.length) {
          printTable(
            deviceClasses.map((c) => [
              c.name,
              c.displayName,
              c.allowed ? pc.green('yes') : pc.dim(c.reasons.join('; ') || 'no'),
            ]),
            ['CLASS', 'NAME', 'ALLOWED'],
          );
        }
      } catch (error) {
        return fail(formatCloudError(error));
      }
    });
}

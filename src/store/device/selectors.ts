import {
  DEVICE_STREAMING_METADATA_KEY,
  DEVICE_TERMINAL_METADATA_KEY,
  type DeviceListItem,
  type DeviceMetricSeries,
  isManagedCloudDevice,
  isWakeableManagedDevice,
} from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';
import { resolveSoleOwnDeviceId } from '@/helpers/executionTarget';

import type { DeviceState } from './initialState';
import {
  DEVICE_LIST_KEY,
  deviceMetricSeriesKey,
  type DeviceMetricSeriesParams,
} from './projection';

const EMPTY_DEVICES: DeviceListItem[] = [];

const deviceList = (s: DeviceState): DeviceListItem[] =>
  s.deviceListMap[DEVICE_LIST_KEY] ?? EMPTY_DEVICES;

/** The list is on screen — from the persisted copy or the server. */
const isDeviceListLoaded = (s: DeviceState): boolean =>
  s.deviceListMap[DEVICE_LIST_KEY] !== undefined;

/**
 * The list was confirmed by the server this session. A persisted copy holds
 * stale `workingDirs` and unknown presence, so writes that merge into a device
 * row wait for this.
 */
const isDeviceListConfirmed = (s: DeviceState): boolean =>
  s.deviceListReplica.entries[DEVICE_LIST_KEY]?.source === 'server';

/**
 * The user's only own online device, when exactly one is online — the web
 * default for an agent with no stored target. Same rule as the server's run
 * plan (`resolveSoleOwnDeviceId`): personal rows, without managed cloud
 * devices. A row from the persisted copy has unknown presence (`online` is
 * `false` until the server confirms it), so it never counts.
 */
const soleOwnDeviceId = (s: DeviceState): string | undefined =>
  resolveSoleOwnDeviceId(
    deviceList(s).map((device) => ({
      deviceId: device.deviceId,
      managed: isManagedCloudDevice(device),
      online: device.online && !device.onlineUnknown,
      scope: device.scope,
    })),
  );

/**
 * Whether a shell opened from the browser can run on this device.
 *
 * The PTY lives in the machine's `lh connect` process or, on a desktop that
 * reports {@link DEVICE_TERMINAL_METADATA_KEY}, in the app's own gateway
 * connection. Terminal RPCs carry a `cli` channel hint the gateway only treats
 * as a *preference*, so a row whose live connections are all from an older
 * desktop answers them with a refusal. Requiring a capable live connection is
 * what keeps the picker from offering a target that cannot open a shell.
 *
 * Two edges: an offline row is a registry entry rather than a reachable host,
 * and a live row that reports no connections at all is a gateway that predates
 * the field — unknown, not unusable.
 */
export const canHostTerminal = (device: DeviceListItem): boolean => {
  if (!device.online) return false;
  const channels = device.channels ?? [];
  if (channels.length === 0) return true;
  const desktopServesTerminal = device.metadata?.[DEVICE_TERMINAL_METADATA_KEY] === '1';
  return channels.some((channel) => {
    const kind = getChannelKind(channel.channel);
    return kind === 'cli' || (kind === 'desktop' && desktopServesTerminal);
  });
};

/**
 * Whether a device can be picked as a chat terminal target: either ready to
 * host a shell right now, or a sleeping managed cloud device that the panel
 * can wake on demand.
 */
export const canSelectTerminalTarget = (device: DeviceListItem): boolean =>
  canHostTerminal(device) || isWakeableManagedDevice(device);

/**
 * Whether another desktop of this account can stream the device's screen now: a personal
 * device (streaming never crosses accounts or workspaces) that is online through a desktop that
 * reported it publishes streams. Whether the viewer is a desktop, and not that very device, is the
 * caller's to check.
 */
export const canHostStream = (device: DeviceListItem): boolean =>
  device.scope === 'personal' &&
  device.online &&
  device.metadata?.[DEVICE_STREAMING_METADATA_KEY] === '1' &&
  (device.channels ?? []).some((channel) => getChannelKind(channel.channel) === 'desktop');

/**
 * Whether any device can host or wake to host a terminal.
 *
 * A boolean, not the filtered list: zustand compares selector results with
 * `Object.is`, and a fresh array on every call would re-render the panel on
 * every unrelated store write.
 */
const hasTerminalTarget = (s: DeviceState): boolean => deviceList(s).some(canSelectTerminalTarget);

const getDeviceById =
  (deviceId: string | undefined) =>
  (s: DeviceState): DeviceListItem | undefined =>
    deviceId ? deviceList(s).find((d) => d.deviceId === deviceId) : undefined;

/**
 * Whether the server has confirmed this device is offline. Returns `false` when
 * `deviceId` is omitted (local IPC), not yet in the store, or hydrated from
 * persistence with unknown presence (`onlineUnknown: true`), so remote RPCs are
 * only paused when we know for sure the device is unreachable.
 */
const isDeviceKnownOffline =
  (deviceId: string | undefined) =>
  (s: DeviceState): boolean => {
    const device = getDeviceById(deviceId)(s);
    return !!device && !device.online && !device.onlineUnknown;
  };

/** A device's user-configured default working directory (per-device fallback cwd). */
const getDeviceDefaultCwd =
  (deviceId: string | undefined) =>
  (s: DeviceState): string | undefined =>
    getDeviceById(deviceId)(s)?.defaultCwd ?? undefined;

/** A device's recent working dirs (also the cache for workspace-init / repoType). */
const getDeviceWorkingDirs = (deviceId: string | undefined) => (s: DeviceState) =>
  getDeviceById(deviceId)(s)?.workingDirs ?? [];

/** A device's health series, or `undefined` until storage or the server answers. */
const getMetricSeries =
  (params: DeviceMetricSeriesParams) =>
  (s: DeviceState): DeviceMetricSeries | undefined =>
    s.deviceMetricSeriesMap[deviceMetricSeriesKey(params)];

export const deviceSelectors = {
  deviceList,
  getDeviceById,
  getDeviceDefaultCwd,
  getDeviceWorkingDirs,
  getMetricSeries,
  hasTerminalTarget,
  isDeviceKnownOffline,
  isDeviceListConfirmed,
  isDeviceListLoaded,
  soleOwnDeviceId,
};

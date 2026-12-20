import {
  DEVICE_STREAMING_METADATA_KEY,
  DEVICE_TERMINAL_METADATA_KEY,
  type DeviceListItem,
  type DeviceMetricSeries,
  isManagedCloudDevice,
} from '@lobechat/types';

import { getChannelKind } from '@/features/DeviceManager/channelKind';
import { resolveSoleOwnDeviceId } from '@/helpers/executionTarget';

import type { DeviceState } from './initialState';
import {
  deviceListKey,
  type DeviceListParams,
  deviceMetricSeriesKey,
  type DeviceMetricSeriesParams,
} from './projection';

const EMPTY_DEVICES: DeviceListItem[] = [];

const listSelectors = (params: DeviceListParams) => {
  const key = deviceListKey(params);
  const deviceList = (s: DeviceState): DeviceListItem[] => s.deviceListMap[key] ?? EMPTY_DEVICES;
  return {
    deviceList,
    getDeviceDefaultCwd: (id: string | undefined) => (s: DeviceState) =>
      id
        ? (deviceList(s).find((item) => item.deviceId === id)?.defaultCwd ?? undefined)
        : undefined,
    soleOwnDeviceId: (s: DeviceState) => resolveOwnDevice(deviceList(s)),
    /** A persisted copy has unknown presence and may have stale working directories. */
    isDeviceListConfirmed: (s: DeviceState) =>
      s.deviceListReplica.entries[key]?.source === 'server',
    isDeviceListLoaded: (s: DeviceState) => s.deviceListMap[key] !== undefined,
  };
};

const {
  deviceList,
  getDeviceDefaultCwd,
  isDeviceListConfirmed,
  isDeviceListLoaded,
  soleOwnDeviceId,
} = listSelectors({});
export const loopDeviceSelectors = listSelectors({ engine: 'go-v1' });

/**
 * The user's only own online device, when exactly one is online — the web
 * default for an agent with no stored target. Same rule as the server's run
 * plan (`resolveSoleOwnDeviceId`): personal rows, without managed cloud
 * devices. A row from the persisted copy has unknown presence (`online` is
 * `false` until the server confirms it), so it never counts.
 */
const resolveOwnDevice = (devices: DeviceListItem[]): string | undefined =>
  resolveSoleOwnDeviceId(
    devices.map((device) => ({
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
 * Whether any device can host a terminal.
 *
 * A boolean, not the filtered list: zustand compares selector results with
 * `Object.is`, and a fresh array on every call would re-render the panel on
 * every unrelated store write.
 */
const hasTerminalTarget = (s: DeviceState): boolean => deviceList(s).some(canHostTerminal);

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

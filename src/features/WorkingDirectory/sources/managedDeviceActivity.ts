import type { DeviceScope } from '@lobechat/types';
import { isManagedCloudDevice } from '@lobechat/types';
import debug from 'debug';

const log = debug('lobe-client:managed-device-activity');

/**
 * Managed cloud machines suspend after 5 minutes of inactivity. Forwarding
 * human interaction at most once a minute keeps an online machine awake while
 * someone is actively reading, editing or typing, and stops immediately once
 * they leave or go idle.
 */
export const HUMAN_ACTIVITY_TOUCH_INTERVAL_MS = 60_000;

/**
 * How long real keyboard/pointer activity keeps dirty unsaved file buffers
 * eligible for periodic keep-alive ticks, so a multi-minute code/doc edit does
 * not suspend before Cmd+S, while an unattended tab stops renewing after 2 min.
 */
export const DIRTY_BUFFER_ACTIVITY_GRACE_MS = 2 * 60_000;

export interface ManagedDeviceActivityCandidate {
  deviceId: string;
  identitySource?: string | null;
  online: boolean;
  scope?: DeviceScope;
}

export interface TouchManagedDeviceActivityDeps {
  isDocumentVisible?: () => boolean;
  now?: () => number;
  /**
   * Whether this call came from a real user DOM gesture (`true`, default) vs a
   * background dirty-buffer timer tick (`false`). Background timer ticks must
   * never refresh `lastHumanInteractionAt`, or they would keep an abandoned tab
   * alive indefinitely.
   */
  recordInteraction?: boolean;
  touchDeviceActivity: (input: { deviceId: string; scope?: DeviceScope }) => Promise<unknown>;
}

const lastTouchByDevice = new Map<string, number>();
const suppressedDevices = new Set<string>();
let lastHumanInteractionAt = 0;

const deviceKey = (device: Pick<ManagedDeviceActivityCandidate, 'deviceId' | 'scope'>) =>
  `${device.scope ?? 'default'}:${device.deviceId}`;

const defaultIsDocumentVisible = () =>
  typeof document === 'undefined' || document.visibilityState === 'visible';

/** A tRPC error whose code says this session may never touch the device (or the server predates the RPC). */
const isPermanentPermissionError = (error: unknown): boolean => {
  const code = (error as { data?: { code?: unknown } } | null)?.data?.code;
  return code === 'FORBIDDEN' || code === 'NOT_FOUND';
};

/** Record that the user interacted with an active surface at `timestamp`. */
export const markHumanSurfaceInteraction = (timestamp = Date.now()) => {
  lastHumanInteractionAt = timestamp;
};

/** Whether the user interacted with the app recently enough to justify dirty-buffer keepalive. */
export const hasRecentHumanInteraction = (
  now = Date.now(),
  graceMs = DIRTY_BUFFER_ACTIVITY_GRACE_MS,
): boolean => lastHumanInteractionAt > 0 && now - lastHumanInteractionAt <= graceMs;

/** Reset module state for unit tests. */
export const resetManagedDeviceActivityState = () => {
  lastTouchByDevice.clear();
  suppressedDevices.clear();
  lastHumanInteractionAt = 0;
};

/**
 * Forward one human interaction signal to an online managed cloud device,
 * throttled per `scope:deviceId` across the entire browser tab.
 *
 * Returns `true` when an RPC was dispatched, `false` when skipped (not a
 * managed cloud device, offline, tab hidden, unauthorized, or within the 60s
 * throttle window).
 */
export const touchManagedDeviceActivity = (
  device: ManagedDeviceActivityCandidate | undefined,
  deps: TouchManagedDeviceActivityDeps,
): boolean => {
  if (!device || !device.online || !isManagedCloudDevice(device)) return false;

  const isVisible = deps.isDocumentVisible ?? defaultIsDocumentVisible;
  if (!isVisible()) return false;

  const now = (deps.now ?? Date.now)();
  if (deps.recordInteraction !== false) {
    markHumanSurfaceInteraction(now);
  }

  const key = deviceKey(device);
  if (suppressedDevices.has(key)) return false;

  const lastAt = lastTouchByDevice.get(key);
  if (lastAt !== undefined && now - lastAt < HUMAN_ACTIVITY_TOUCH_INTERVAL_MS) {
    return false;
  }

  lastTouchByDevice.set(key, now);
  void deps.touchDeviceActivity({ deviceId: device.deviceId, scope: device.scope }).catch((err) => {
    // Viewers or non-enrollers of private workspace devices get FORBIDDEN:
    // suppress further touches in this session instead of spamming 403s.
    // Transient errors keep the 60s timestamp so failures never amplify traffic.
    if (isPermanentPermissionError(err)) {
      log('suppressing keep-alive for %s: %O', key, err);
      suppressedDevices.add(key);
      return;
    }
    log('keep-alive touch failed for %s: %O', key, err);
  });

  return true;
};

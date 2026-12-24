import { isWakeableManagedDevice } from '@lobechat/types';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import {
  getManagedDeviceWakeRefusal,
  type ManagedDeviceWakeRefusal,
  wakeManagedDeviceAndWait,
} from '@/features/ChatInput/ControlBar/reconnectDevice';
import { deviceService } from '@/services/device';
import { useDeviceList } from '@/store/device/useDeviceList';

/**
 * Whether a device's folders or files can be accessed yet:
 * - `checking`: the device list has not confirmed the device's presence yet.
 * - `waking`: a sleeping managed cloud device was asked to start; waiting for it.
 * - `starting`: it accepted the wake but is still not online after the wait.
 * - `failed`: the wake request failed.
 * - `ready`: access the device. Also the answer for any device this hook cannot
 *   wake (an ordinary connected device, an unknown id, a failed device list),
 *   or when `autoWake` is false and `sleeping` reports it is still asleep.
 */
export type DeviceWakeStatus = 'checking' | 'failed' | 'ready' | 'starting' | 'waking';

export interface UseManagedDeviceWakeOptions {
  /**
   * Start waking on mount when `true` (default). Pass `false` on passive
   * surfaces (a cached file tree, a restored tab) so viewing cached state costs
   * nothing until the user clicks Wake (`retry`) or another surface starts waking.
   */
  autoWake?: boolean;
}

export interface ManagedDeviceWake {
  /** Display name of the target device when known (`friendlyName` or `hostname`). */
  deviceName?: string;
  /**
   * Why a `failed` wake was refused when retrying cannot help: the owner's device time ran out
   * (`funds`) or the running-machine limit is reached (`quota`).
   */
  refusal?: ManagedDeviceWakeRefusal;
  /** Ask the device to start (or start again after `starting` / `failed`). */
  retry: () => void;
  /** True when `autoWake` is false and the device is a wakeable cloud machine with no wake started yet. */
  sleeping?: boolean;
  status: DeviceWakeStatus;
}

/**
 * Wakes in flight in this tab, by scope and device. Several surfaces (side-by-side composers,
 * the folder picker, file preview) can need the same machine at once; they share one wake request
 * and one polling loop instead of each starting their own.
 */
interface InflightWake {
  promise: ReturnType<typeof wakeManagedDeviceAndWait>;
  subscribers: number;
}

const inflightWakes = new Map<string, InflightWake>();
const inflightListeners = new Set<() => void>();

const notifyInflightListeners = () => {
  for (const listener of inflightListeners) listener();
};

const subscribeInflightWakes = (listener: () => void) => {
  inflightListeners.add(listener);
  return () => {
    inflightListeners.delete(listener);
  };
};

/** Forget wakes in flight; for tests that leave a wake pending. */
export const resetInflightWakes = () => {
  inflightWakes.clear();
  notifyInflightListeners();
};

/**
 * Wake a sleeping managed cloud device as soon as a surface needs it, without
 * the user pressing "Wake now" in the device picker first. When `autoWake` is
 * `false`, observes sleeping/inflight state passively until `retry()` is called.
 */
export const useManagedDeviceWake = (
  deviceId: string,
  options?: UseManagedDeviceWakeOptions,
): ManagedDeviceWake => {
  const autoWake = options?.autoWake ?? true;
  const { data: devices, error, isConfirmed, mutate } = useDeviceList();
  const device = devices?.find((item) => item.deviceId === deviceId);
  const deviceName = device?.friendlyName || device?.hostname || undefined;
  // Only a server-confirmed row says the device is asleep: a persisted row
  // reads offline until then.
  const wakeable = isConfirmed && !!device && isWakeableManagedDevice(device);
  const scope = device?.scope;
  const inflightKey = scope && deviceId ? `${scope}:${deviceId}` : '';

  const hasInflight = useSyncExternalStore(
    subscribeInflightWakes,
    () => Boolean(inflightKey && inflightWakes.has(inflightKey)),
    () => false,
  );

  const [attempt, setAttempt] = useState(0);
  const [manualWakeDeviceId, setManualWakeDeviceId] = useState<string>();
  const manualRequested = manualWakeDeviceId === deviceId;
  const shouldWake = wakeable && Boolean(scope) && (autoWake || manualRequested || hasInflight);

  const [outcome, setOutcome] = useState<{
    attempt: number;
    deviceId: string;
    refusal?: ManagedDeviceWakeRefusal;
    status: 'failed' | 'starting';
  }>();

  useEffect(() => {
    if (device?.online && manualWakeDeviceId === deviceId) {
      setManualWakeDeviceId(undefined);
    }
  }, [device?.online, deviceId, manualWakeDeviceId]);

  useEffect(() => {
    if (!shouldWake || !scope) return;
    let stopped = false;

    const key = `${scope}:${deviceId}`;
    let wake = inflightWakes.get(key);
    if (!wake) {
      // The loop belongs to the shared wake, not to the surface that started it: it keeps going
      // while any surface still waits on the machine, and stops once the last one has left.
      const created: InflightWake = {
        promise: wakeManagedDeviceAndWait(
          { deviceId, scope },
          {
            refreshDevices: mutate,
            shouldStop: () => created.subscribers === 0,
            wakeManagedDevice: (input) => deviceService.wakeManagedDevice(input),
          },
        ).finally(() => {
          if (inflightWakes.get(key) === created) {
            inflightWakes.delete(key);
            notifyInflightListeners();
          }
        }),
        subscribers: 0,
      };
      inflightWakes.set(key, created);
      wake = created;
      notifyInflightListeners();
    }
    const shared = wake;
    shared.subscribers += 1;

    shared.promise
      .then((result) => {
        // `connected` needs no state: the refreshed list shows the device online.
        if (!stopped && result === 'starting')
          setOutcome({ attempt, deviceId, status: 'starting' });
      })
      .catch((cause) => {
        console.error('Failed to wake the managed device', cause);
        if (!stopped) {
          setOutcome({
            attempt,
            deviceId,
            refusal: getManagedDeviceWakeRefusal(cause),
            status: 'failed',
          });
        }
      });

    return () => {
      stopped = true;
      shared.subscribers -= 1;
    };
  }, [attempt, deviceId, mutate, scope, shouldWake]);

  const retry = useCallback(() => {
    setManualWakeDeviceId(deviceId);
    setAttempt((value) => value + 1);
  }, [deviceId]);

  if (wakeable) {
    if (!shouldWake) {
      return {
        deviceName,
        retry,
        sleeping: true,
        status: 'ready',
      };
    }
    const settled = outcome?.attempt === attempt && outcome.deviceId === deviceId;
    return {
      deviceName,
      refusal: settled ? outcome.refusal : undefined,
      retry,
      sleeping: false,
      status: settled ? outcome.status : 'waking',
    };
  }
  // A persisted row that may still be a sleeping device: wait for the server.
  if (!isConfirmed && !error && !device?.online) {
    return { deviceName, retry, sleeping: false, status: 'checking' };
  }

  return { deviceName, retry, sleeping: false, status: 'ready' };
};

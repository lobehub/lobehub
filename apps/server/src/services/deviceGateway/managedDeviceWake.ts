import { type LobeChatDatabase } from '@lobechat/database';
import {
  type ManagedDeviceWakeFailureReason,
  type ManagedDeviceWakeRequestResult,
  type ManagedDeviceWakeSource,
  recordManagedDeviceOnlineWait,
  recordManagedDeviceWakeRequest,
} from '@lobechat/observability-otel/modules/managed-device-wake';
import { isManagedCloudDevice } from '@lobechat/types';
import debug from 'debug';
import pMap from 'p-map';

import { managedDeviceProvider, type ManagedDeviceScope } from '@/business/server/managedDevice';
import { DeviceModel } from '@/database/models/device';

import { deviceGateway } from './index';

const log = debug('lobe-server:managed-device-wake');

/** Fast poll interval during the first 10 s of a managed device wake (warm pool / gVisor). */
export const MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS = 500;

/** Medium poll interval between 10 s and 30 s of a managed device wake. */
export const MANAGED_DEVICE_WAKE_MEDIUM_POLL_INTERVAL_MS = 1000;

/** Steady-state poll interval after 30 s of waiting for a managed device wake. */
export const MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS = 2000;

/**
 * Adaptive wake poll interval: polls rapidly (500 ms) during the first 10 s so
 * warm-pool / gVisor wakes are detected with minimal tail jitter, steps to 1 s
 * through 30 s, and settles at 2 s thereafter.
 */
export const getManagedDeviceWakePollIntervalMs = (elapsedMs: number): number => {
  if (elapsedMs < 10_000) return MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS;
  if (elapsedMs < 30_000) return MANAGED_DEVICE_WAKE_MEDIUM_POLL_INTERVAL_MS;
  return MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS;
};

/**
 * How long a dispatch waits for a woken managed device before it gives up.
 * Sized to absorb a zombie Pod recycle (up to 30 s suspend wait) plus a slow
 * cold boot / node scale-up, while running off the HTTP path and stopping
 * immediately when `shouldStop` becomes true.
 */
export const MANAGED_DEVICE_WAKE_TIMEOUT_MS = 240_000;

/**
 * Interval between best-effort re-wake pokes while waiting for a managed device
 * to connect. Safely past `WAKE_DEDUPE_MS` (30 s), so a Pod that was `RUNNING`
 * under the zombie grace window when the first wake landed gets re-evaluated
 * and auto-recycled within the same wait.
 */
export const MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS = 60_000;

/** Skip re-poking when too little wait budget remains for a fresh wake to connect. */
const MANAGED_DEVICE_WAKE_REPOKE_MIN_REMAINING_MS = 15_000;

/** The retry delay a `DEVICE_WAKING` tool result asks the model to wait. */
export const MANAGED_DEVICE_WAKING_RETRY_AFTER_SECONDS = 15;

/**
 * How long a tool call that reached a starting managed device waits for it
 * before answering `DEVICE_WAKING`. The model has no way to wait on its own,
 * so a short wait here saves a model step per retry.
 */
export const MANAGED_DEVICE_TOOL_CALL_WAIT_MS = 30_000;

/** The longest a wake request may hold its caller. */
export const MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS = 10_000;

/** Error code of a tool call that reached a managed cloud device while it starts. */
export const DEVICE_WAKING_ERROR_CODE = 'DEVICE_WAKING';

/** A managed cloud device as a run addresses it. */
export interface ManagedDeviceTarget {
  deviceId: string;
  /** Which principal pool holds the device. */
  scope: 'personal' | 'workspace';
  /** The device's workspace, set only for a workspace device (its gateway pool). */
  workspaceId?: string;
}

interface CallerScope {
  db: LobeChatDatabase;
  userId: string;
  /** The run's workspace; a personal device of the caller is still found. */
  workspaceId?: string;
}

/**
 * The managed cloud device behind `deviceId`, as the caller sees it.
 *
 * Returns `undefined` when the deployment offers no managed devices, the row
 * is not visible to the caller, or the device is an ordinary connected one.
 * A workspace row wins over a personal row with the same id, the same order
 * the dispatch paths use.
 */
const findManagedDevice = async (
  { db, userId, workspaceId }: CallerScope,
  deviceId: string,
): Promise<ManagedDeviceTarget | undefined> => {
  if (!(await managedDeviceProvider.isAvailable())) return;

  try {
    const model = new DeviceModel(db, userId, workspaceId);
    const workspaceRow = workspaceId ? await model.findWorkspaceDeviceById(deviceId) : undefined;
    const row = workspaceRow ?? (await model.findPersonalByDeviceId(deviceId));
    if (!row || !isManagedCloudDevice(row)) return;

    return row.workspaceId
      ? { deviceId, scope: 'workspace', workspaceId: row.workspaceId }
      : { deviceId, scope: 'personal' };
  } catch (error) {
    log('findManagedDevice: lookup failed for deviceId=%s: %O', deviceId, error);
    return;
  }
};

/** Whether the gateway has a live connection for this managed device now. */
const isManagedDeviceOnline = async (
  userId: string,
  target: ManagedDeviceTarget,
): Promise<boolean> => {
  const online = await deviceGateway.queryDeviceList(userId, target.workspaceId);
  return online.some((device) => device.deviceId === target.deviceId);
};

/**
 * Whether this deployment can wake a managed cloud device: it offers managed devices and has a
 * gateway a woken device could be reached through.
 */
export const canWakeManagedDevices = async (): Promise<boolean> =>
  deviceGateway.isConfigured && (await managedDeviceProvider.isAvailable());

/**
 * The managed cloud devices among `candidateIds` that are offline and can be
 * woken. Feed the ids to `resolveExecutionPlan({ wakeableDeviceIds })`.
 *
 * Costs nothing when the deployment has no managed devices. When the caller
 * already knows the online set, pass it so no gateway read is made; otherwise
 * each managed candidate is checked with the gateway.
 */
export const findWakeableManagedDevices = async (
  caller: CallerScope,
  candidateIds: (string | null | undefined)[],
  onlineDeviceIds?: string[],
): Promise<ManagedDeviceTarget[]> => {
  if (!(await canWakeManagedDevices())) return [];

  const ids = [...new Set(candidateIds.filter((id): id is string => !!id))].filter(
    (id) => !onlineDeviceIds?.includes(id),
  );
  const targets = await pMap(
    ids,
    async (deviceId) => {
      const target = await findManagedDevice(caller, deviceId);
      if (!target) return;
      if (!onlineDeviceIds && (await isManagedDeviceOnline(caller.userId, target))) return;
      return target;
    },
    { concurrency: 3 },
  );

  return targets.filter((target): target is ManagedDeviceTarget => !!target);
};

class ManagedDeviceWakeTimeoutError extends Error {
  constructor() {
    super('Wake request timed out');
    this.name = 'ManagedDeviceWakeTimeoutError';
  }
}

const isTimeoutError = (error: unknown): boolean => {
  if (error instanceof ManagedDeviceWakeTimeoutError) return true;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return true;
  }
  const cause = (error as { cause?: { name?: unknown } } | null)?.cause;
  return cause?.name === 'TimeoutError' || cause?.name === 'AbortError';
};

/** Classify a failed wake request into bounded metric result and failure reason labels. */
export const classifyManagedDeviceWakeError = (
  error: unknown,
): {
  reason: ManagedDeviceWakeFailureReason;
  result: Exclude<ManagedDeviceWakeRequestResult, 'accepted'>;
} => {
  const refusal = getManagedDeviceWakeRefusal(error);
  if (refusal) return { reason: refusal, result: 'refused' };
  if (isTimeoutError(error)) return { reason: 'timeout', result: 'timeout' };
  if (error instanceof Error && error.name === 'ManagedDeviceNotFoundError') {
    return { reason: 'not_found', result: 'error' };
  }
  return { reason: 'provider_error', result: 'error' };
};

const toProviderScope = (userId: string, target: ManagedDeviceTarget): ManagedDeviceScope =>
  target.workspaceId ? { userId, workspaceId: target.workspaceId } : { userId };

const isPromiseLike = <T>(value: T | PromiseLike<T>): value is PromiseLike<T> =>
  typeof value === 'object' &&
  value !== null &&
  'then' in value &&
  typeof (value as { then?: unknown }).then === 'function';

/**
 * Emit a wake/wait metric enriched with optional provider attributes without
 * ever blocking or extending the caller's deadline. A synchronous provider
 * lookup records inline; an asynchronous lookup is detached so a slow or
 * stalled telemetry dependency cannot hold up wake RPCs or retries.
 */
const emitWithExtraWakeMetricAttributes = (
  scope: ManagedDeviceScope,
  deviceId: string,
  emit: (extraAttributes?: Record<string, string>) => void,
) => {
  const resolver = managedDeviceProvider.resolveWakeMetricAttributes;
  if (!resolver) {
    emit(undefined);
    return;
  }

  let maybeAttributes:
    Promise<Record<string, string> | undefined> | Record<string, string> | undefined;
  try {
    maybeAttributes = resolver(scope, deviceId);
  } catch (error) {
    log('resolveExtraWakeMetricAttributes: lookup failed for deviceId=%s: %O', deviceId, error);
    emit(undefined);
    return;
  }

  if (isPromiseLike(maybeAttributes)) {
    void Promise.resolve(maybeAttributes).then(
      (extraAttributes) => {
        emit(extraAttributes);
      },
      (error) => {
        log('resolveExtraWakeMetricAttributes: lookup failed for deviceId=%s: %O', deviceId, error);
        emit(undefined);
      },
    );
    return;
  }

  emit(maybeAttributes);
};

/**
 * Ask the provider to start a managed device and wait until it accepts the
 * request. Throws when the provider refuses it or takes longer than
 * `MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS`.
 */
const requestProviderWake = async (
  userId: string,
  target: ManagedDeviceTarget,
  source: ManagedDeviceWakeSource,
): Promise<void> => {
  const scope = toProviderScope(userId, target);
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      managedDeviceProvider.wake(scope, target.deviceId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ManagedDeviceWakeTimeoutError()),
          MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS,
        );
      }),
    ]);
    const durationMs = Date.now() - startedAt;
    emitWithExtraWakeMetricAttributes(scope, target.deviceId, (extraAttributes) => {
      recordManagedDeviceWakeRequest({
        durationMs,
        extraAttributes,
        reason: 'none',
        result: 'accepted',
        scope: target.scope,
        source,
      });
    });
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const { reason, result } = classifyManagedDeviceWakeError(error);
    emitWithExtraWakeMetricAttributes(scope, target.deviceId, (extraAttributes) => {
      recordManagedDeviceWakeRequest({
        durationMs,
        extraAttributes,
        reason,
        result,
        scope: target.scope,
        source,
      });
    });
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * {@link wakeManagedDevice}, for a caller that reports why the wake failed. Resolves `undefined`
 * when the provider accepted the request, and the failure reason otherwise.
 */
export const wakeManagedDeviceOrReason = async (
  userId: string,
  target: ManagedDeviceTarget,
  { source = 'unknown' }: { source?: ManagedDeviceWakeSource } = {},
): Promise<ManagedDeviceWakeFailureReason | undefined> => {
  try {
    await requestProviderWake(userId, target, source);
    log('wakeManagedDevice: wake accepted for deviceId=%s', target.deviceId);
    return undefined;
  } catch (error) {
    const { reason } = classifyManagedDeviceWakeError(error);
    console.warn('[ManagedDeviceWake] Wake request failed', {
      deviceId: target.deviceId,
      error: error instanceof Error ? error.message : String(error),
      reason,
      userId,
    });
    return reason;
  }
};

/**
 * Ask the provider to start a managed device. Resolves `true` when the provider
 * accepted the request, and `false` when it refused it (for example, the
 * device is being deleted) or did not answer in time. A failure is logged, not
 * thrown: the device stays offline, and every caller already handles an
 * offline device. A caller must not wait for a device after `false`, because
 * it will not come online. Never holds the caller longer than
 * `MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS`.
 */
export const wakeManagedDevice = async (
  userId: string,
  target: ManagedDeviceTarget,
  options?: { source?: ManagedDeviceWakeSource },
): Promise<boolean> => !(await wakeManagedDeviceOrReason(userId, target, options));

/**
 * Why a provider refused to wake a managed device, when the user can act on it:
 *
 * - `quota`: the plan runs no more devices at once.
 * - `funds`: the owner has no device time left to pay for it.
 *
 * A provider reports one by throwing an error whose `wakeRefusal` names it.
 * Any other error reads as the device failing to wake.
 */
export type ManagedDeviceWakeRefusal = 'funds' | 'quota';

/** Message of a refused wake, as the wake procedure answers it; the client localizes each code. */
export const MANAGED_DEVICE_WAKE_REFUSAL_MESSAGES: Record<ManagedDeviceWakeRefusal, string> = {
  funds: 'MANAGED_DEVICE_FUNDS_EXHAUSTED',
  quota: 'MANAGED_DEVICE_QUOTA_EXCEEDED',
};

/** The refusal a provider's wake error carries, if any. */
export const getManagedDeviceWakeRefusal = (
  error: unknown,
): ManagedDeviceWakeRefusal | undefined => {
  const refusal = (error as { wakeRefusal?: unknown } | null)?.wakeRefusal;
  return refusal === 'funds' || refusal === 'quota' ? refusal : undefined;
};

/**
 * Wake a managed cloud device because the user asked for it (the device
 * picker's wake control). Unlike {@link wakeManagedDevice}, the caller needs
 * the result:
 *
 * - `'not-managed'`: the deployment offers no managed devices, the row is not
 *   visible to the caller, or the device is an ordinary connected one.
 * - `'accepted'`: the provider accepted the request. The device is not online
 *   yet; watch the device list for that.
 *
 * Throws when the provider refuses the request or does not answer in time.
 */
export const requestManagedDeviceWake = async (
  caller: CallerScope,
  deviceId: string,
  { source = 'manual' }: { source?: ManagedDeviceWakeSource } = {},
): Promise<'accepted' | 'not-managed'> => {
  const target = await findManagedDevice(caller, deviceId);
  if (!target) return 'not-managed';

  await requestProviderWake(caller.userId, target, source);
  log('requestManagedDeviceWake: wake accepted for deviceId=%s', deviceId);
  return 'accepted';
};

/**
 * Poll the gateway until a woken managed device connects. Resolves `true` when
 * it is online, and `false` when `timeoutMs` passes or `shouldStop` (asked
 * before each poll) answers true. A failed poll counts as "not online yet".
 *
 * The default timeout is long: call it with that default only off the request
 * path (after the response, or in a background job).
 */
export const waitForManagedDeviceOnline = async (
  userId: string,
  target: ManagedDeviceTarget,
  {
    rewakeOnStall = true,
    shouldStop,
    source = 'unknown',
    timeoutMs = MANAGED_DEVICE_WAKE_TIMEOUT_MS,
  }: {
    /** Re-issue best-effort wakes during long stalls so zombie Pods can self-heal mid-wait. */
    rewakeOnStall?: boolean;
    shouldStop?: () => Promise<boolean>;
    source?: ManagedDeviceWakeSource;
    timeoutMs?: number;
  } = {},
): Promise<boolean> => {
  const scope = toProviderScope(userId, target);
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let nextRepokeAt = startedAt + MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS;
  let rewakeDisabled = !rewakeOnStall;

  while (true) {
    try {
      if (await shouldStop?.()) {
        const waitedMs = Date.now() - startedAt;
        emitWithExtraWakeMetricAttributes(scope, target.deviceId, (extraAttributes) => {
          recordManagedDeviceOnlineWait({
            durationMs: waitedMs,
            extraAttributes,
            result: 'stopped',
            scope: target.scope,
            source,
          });
        });
        return false;
      }
      if (await isManagedDeviceOnline(userId, target)) {
        const waitedMs = Date.now() - startedAt;
        log('waitForManagedDeviceOnline: deviceId=%s online after %dms', target.deviceId, waitedMs);
        emitWithExtraWakeMetricAttributes(scope, target.deviceId, (extraAttributes) => {
          recordManagedDeviceOnlineWait({
            durationMs: waitedMs,
            extraAttributes,
            result: 'online',
            scope: target.scope,
            source,
          });
        });
        return true;
      }
    } catch (error) {
      log('waitForManagedDeviceOnline: poll failed: %O', error);
    }
    const now = Date.now();
    const remaining = deadline - now;
    if (remaining <= 0) break;
    if (
      !rewakeDisabled &&
      now >= nextRepokeAt &&
      remaining > MANAGED_DEVICE_WAKE_REPOKE_MIN_REMAINING_MS
    ) {
      nextRepokeAt = now + MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS;
      const reason = await wakeManagedDeviceOrReason(userId, target, { source });
      if (reason === 'funds' || reason === 'quota' || reason === 'not_found') {
        rewakeDisabled = true;
      }
    }
    const pollIntervalMs = getManagedDeviceWakePollIntervalMs(Date.now() - startedAt);
    await new Promise<void>((resolve) =>
      setTimeout(resolve, Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()))),
    );
  }

  const waitedMs = Date.now() - startedAt;
  emitWithExtraWakeMetricAttributes(scope, target.deviceId, (extraAttributes) => {
    recordManagedDeviceOnlineWait({
      durationMs: waitedMs,
      extraAttributes,
      result: 'timeout',
      scope: target.scope,
      source,
    });
  });
  console.warn('[ManagedDeviceWake] Managed device did not come online in time', {
    deviceId: target.deviceId,
    scope: target.scope,
    userId,
    waitedMs,
    workspaceId: target.workspaceId,
  });
  return false;
};

/** The structured tool result for a call that reached a managed device while it starts. */
export const buildDeviceWakingResult = (
  deviceId: string,
): {
  content: string;
  error: {
    code: typeof DEVICE_WAKING_ERROR_CODE;
    deviceId: string;
    message: string;
    retryAfterSeconds: number;
  };
  success: false;
} => {
  const message = `Device "${deviceId}" is a managed cloud device and is still starting. Nothing ran on it. Retry the same call in about ${MANAGED_DEVICE_WAKING_RETRY_AFTER_SECONDS} seconds; do not ask the user to reconnect it.`;

  return {
    content: message,
    error: {
      code: DEVICE_WAKING_ERROR_CODE,
      deviceId,
      message,
      retryAfterSeconds: MANAGED_DEVICE_WAKING_RETRY_AFTER_SECONDS,
    },
    success: false,
  };
};

const DEVICE_UNREACHABLE_CODES = [
  'DEVICE_OFFLINE',
  'DEVICE_NOT_FOUND',
  'DEVICE_CHANNEL_UNAVAILABLE',
];

/**
 * Whether a failed device call failed because the device has no live
 * connection, as opposed to the tool itself failing on the device.
 */
export const isDeviceUnreachableResult = (result: {
  error?: unknown;
  errorData?: { code?: string } | null;
  success?: boolean;
}): boolean => {
  if (result.success) return false;
  if (result.errorData?.code && DEVICE_UNREACHABLE_CODES.includes(result.errorData.code))
    return true;
  return (
    typeof result.error === 'string' &&
    DEVICE_UNREACHABLE_CODES.some((code) => (result.error as string).includes(code))
  );
};

/**
 * Handle a call that reached a managed cloud device without a live
 * connection: wake the device and wait up to
 * `MANAGED_DEVICE_TOOL_CALL_WAIT_MS` for it.
 *
 * - `undefined`: not a managed device, none is available, or the provider
 *   refused the wake. Report the failure as before.
 * - `'online'`: the device is online now. The caller can retry the call once.
 * - otherwise the `DEVICE_WAKING` result to return, so the model retries.
 */
export const awaitManagedDeviceForToolCall = async (
  caller: CallerScope,
  deviceId: string,
): Promise<'online' | ReturnType<typeof buildDeviceWakingResult> | undefined> => {
  const target = await findManagedDevice(caller, deviceId);
  if (!target) return;
  if (await isManagedDeviceOnline(caller.userId, target)) return 'online';

  // A refused wake will not bring the device online, so do not wait for it.
  if (!(await wakeManagedDevice(caller.userId, target, { source: 'tool_call' }))) return;
  const online = await waitForManagedDeviceOnline(caller.userId, target, {
    source: 'tool_call',
    timeoutMs: MANAGED_DEVICE_TOOL_CALL_WAIT_MS,
  });
  return online ? 'online' : buildDeviceWakingResult(deviceId);
};

/**
 * Start a managed cloud device the model activated with `activateDevice`.
 * A cloud device is always online for the model, so activation does not wait
 * for it to connect: its tool calls wait for it instead
 * ({@link awaitManagedDeviceForToolCall}).
 *
 * - `undefined`: not a managed device, none is available, or the provider
 *   refused the wake. Report the device as offline.
 * - `'online'`: it is online already.
 * - `'starting'`: the provider accepted the wake.
 */
export const startManagedDeviceForActivation = async (
  caller: CallerScope,
  deviceId: string,
): Promise<'online' | 'starting' | undefined> => {
  const target = await findManagedDevice(caller, deviceId);
  if (!target) return;
  if (await isManagedDeviceOnline(caller.userId, target)) return 'online';

  return (await wakeManagedDevice(caller.userId, target, { source: 'device_activate' }))
    ? 'starting'
    : undefined;
};

import { diag, metrics } from '@opentelemetry/api';

export const MANAGED_DEVICE_WAKE_METER_NAME = 'managed-device-wake';

export const MANAGED_DEVICE_WAKE_REQUEST_DURATION_METRIC = 'managed_device_wake_request_duration';
export const MANAGED_DEVICE_ONLINE_WAIT_DURATION_METRIC = 'managed_device_online_wait_duration';

export type ManagedDeviceWakeSource =
  | 'channel_dispatch'
  | 'device_activate'
  | 'hetero_dispatch'
  | 'manual'
  | 'provisioning'
  | 'run_prewake'
  | 'tool_call'
  | 'unknown';

export type ManagedDeviceWakeScope = 'personal' | 'workspace';

export type ManagedDeviceWakeRequestResult = 'accepted' | 'error' | 'refused' | 'timeout';

export type ManagedDeviceWakeFailureReason =
  'funds' | 'none' | 'not_found' | 'provider_error' | 'quota' | 'timeout';

export type ManagedDeviceOnlineWaitResult = 'online' | 'stopped' | 'timeout';

export interface ManagedDeviceWakeRequestMetric {
  durationMs: number;
  extraAttributes?: Record<string, string>;
  reason: ManagedDeviceWakeFailureReason;
  result: ManagedDeviceWakeRequestResult;
  scope: ManagedDeviceWakeScope;
  source: ManagedDeviceWakeSource;
}

export interface ManagedDeviceOnlineWaitMetric {
  durationMs: number;
  extraAttributes?: Record<string, string>;
  result: ManagedDeviceOnlineWaitResult;
  scope: ManagedDeviceWakeScope;
  source: ManagedDeviceWakeSource;
}

const createInstruments = () => {
  const meter = metrics.getMeter(MANAGED_DEVICE_WAKE_METER_NAME);
  return {
    onlineWaitDuration: meter.createHistogram(MANAGED_DEVICE_ONLINE_WAIT_DURATION_METRIC, {
      description: 'Time waited for a woken managed cloud device to connect to the device gateway.',
      unit: 'ms',
    }),
    onlineWaits: meter.createCounter('managed_device_online_waits_total', {
      description:
        'Managed cloud device online waits after wake by trigger source, scope, and outcome.',
      unit: '{wait}',
    }),
    wakeRequestDuration: meter.createHistogram(MANAGED_DEVICE_WAKE_REQUEST_DURATION_METRIC, {
      description: 'Duration of managed cloud device wake requests sent to the provider.',
      unit: 'ms',
    }),
    wakeRequests: meter.createCounter('managed_device_wake_requests_total', {
      description:
        'Managed cloud device wake requests by trigger source, scope, outcome, and failure reason.',
      unit: '{request}',
    }),
  };
};

let instruments: ReturnType<typeof createInstruments> | undefined;

/** Bind instruments lazily so imports before OTEL registration do not capture a no-op meter. */
const getInstruments = () => (instruments ??= createInstruments());

const RESERVED_ATTRIBUTE_KEYS = new Set(['reason', 'result', 'scope', 'source']);

const sanitizeExtraAttributes = (
  extraAttributes?: Record<string, string>,
): Record<string, string> | undefined => {
  if (!extraAttributes) return undefined;
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(extraAttributes)) {
    if (!RESERVED_ATTRIBUTE_KEYS.has(key)) sanitized[key] = value;
  }
  return sanitized;
};

const runTelemetry = (operation: () => void) => {
  try {
    operation();
  } catch (error) {
    diag.error('[observability-otel] managed-device-wake metric recording failed', error);
  }
};

export const recordManagedDeviceWakeRequest = (metric: ManagedDeviceWakeRequestMetric) => {
  runTelemetry(() => {
    const { wakeRequestDuration, wakeRequests } = getInstruments();
    const baseAttributes = {
      ...sanitizeExtraAttributes(metric.extraAttributes),
      result: metric.result,
      scope: metric.scope,
      source: metric.source,
    };

    wakeRequests.add(1, {
      ...baseAttributes,
      reason: metric.reason,
    });
    wakeRequestDuration.record(
      Number.isFinite(metric.durationMs) ? Math.max(0, metric.durationMs) : 0,
      baseAttributes,
    );
  });
};

export const recordManagedDeviceOnlineWait = (metric: ManagedDeviceOnlineWaitMetric) => {
  runTelemetry(() => {
    const { onlineWaitDuration, onlineWaits } = getInstruments();
    const attributes = {
      ...sanitizeExtraAttributes(metric.extraAttributes),
      result: metric.result,
      scope: metric.scope,
      source: metric.source,
    };

    onlineWaits.add(1, attributes);
    onlineWaitDuration.record(
      Number.isFinite(metric.durationMs) ? Math.max(0, metric.durationMs) : 0,
      attributes,
    );
  });
};

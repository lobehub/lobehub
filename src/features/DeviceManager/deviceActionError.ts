import { t } from 'i18next';

/**
 * Server refusal raised by `assertDeviceNotBoundToFixedAgent` when a workspace
 * device that a workspace agent pins as its fixed run device would be hidden
 * (made private) or removed.
 */
export const DEVICE_BOUND_TO_FIXED_AGENT = 'DeviceBoundToFixedAgent';

/**
 * Server refusal raised by `assertOwnDeviceSlot` when a new device would take
 * the personal or workspace pool past the devices its plan allows.
 */
export const OWN_DEVICE_LIMIT_REACHED = 'OwnDeviceLimitReached';

interface DeviceErrorData {
  code?: unknown;
  limit?: unknown;
  scope?: unknown;
}

const readErrorData = (error: unknown): DeviceErrorData | undefined =>
  (error as { data?: { errorData?: DeviceErrorData } } | null)?.data?.errorData;

/** Copy for a full device pool, or `undefined` for any other error. */
const getOwnDeviceLimitMessage = (data: DeviceErrorData | undefined): string | undefined => {
  if (data?.code !== OWN_DEVICE_LIMIT_REACHED) return undefined;
  const key =
    data.scope === 'workspace'
      ? 'devices.errors.workspaceDeviceLimitReached'
      : 'devices.errors.ownDeviceLimitReached';
  return t(key, { limit: data.limit, ns: 'setting' });
};

/**
 * Toast copy for a failed device-management mutation (publish / make private /
 * remove / share). Known refusals map to localized, actionable copy; other
 * server messages are user-facing and shown verbatim, with a generic fallback
 * when the error carries none (e.g. a network failure without a message).
 */
export const getDeviceActionErrorMessage = (error: unknown): string => {
  const data = readErrorData(error);
  if (data?.code === DEVICE_BOUND_TO_FIXED_AGENT)
    return t('devices.errors.boundToFixedAgent', { ns: 'setting' });
  const limitMessage = getOwnDeviceLimitMessage(data);
  if (limitMessage) return limitMessage;

  const message = (error as { message?: unknown } | null)?.message;
  if (typeof message === 'string' && message.trim()) return message;

  return t('operationFailed', { ns: 'common' });
};

export interface DeviceShareErrorView {
  /** Raw server message, folded behind "Show details" */
  detail?: string;
  /** Set when the refusal is a full device pool, so the dialog can offer an upgrade. */
  ownDeviceLimitScope?: 'personal' | 'workspace';
  /** One actionable line shown beside the Share button */
  summary: string;
}

/**
 * Inline copy for a failed share in the share dialog. Known refusals keep their
 * localized copy; anything else gets a fixed retry line, with the server message
 * (often English, e.g. a PRECONDITION_FAILED when the device dropped offline)
 * kept as folded detail rather than shown as the summary.
 */
export const getDeviceShareErrorView = (
  error: unknown,
  workspaceName: string,
): DeviceShareErrorView => {
  const data = readErrorData(error);
  if (data?.code === DEVICE_BOUND_TO_FIXED_AGENT)
    return { summary: t('devices.errors.boundToFixedAgent', { ns: 'setting' }) };
  const limitMessage = getOwnDeviceLimitMessage(data);
  if (limitMessage) {
    const ownDeviceLimitScope = data?.scope === 'workspace' ? 'workspace' : 'personal';
    return { ownDeviceLimitScope, summary: limitMessage };
  }

  const message = (error as { message?: unknown } | null)?.message;
  return {
    detail: typeof message === 'string' && message.trim() ? message : undefined,
    summary: t('devices.share.failedRetry', { name: workspaceName, ns: 'setting' }),
  };
};

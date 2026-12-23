import { describe, expect, it, vi } from 'vitest';

import {
  DEVICE_BOUND_TO_FIXED_AGENT,
  getDeviceActionErrorMessage,
  getDeviceShareErrorView,
  OWN_DEVICE_LIMIT_REACHED,
} from './deviceActionError';

vi.mock('i18next', () => ({
  t: (key: string, options?: { limit?: number; ns?: string }) =>
    `${options?.ns}:${key}${options?.limit === undefined ? '' : `(${options.limit})`}`,
}));

const trpcError = (message: string, errorData?: Record<string, unknown>) =>
  Object.assign(new Error(message), {
    data: { code: 'PRECONDITION_FAILED', errorData, httpStatus: 412 },
  });

describe('getDeviceActionErrorMessage', () => {
  it('maps the fixed-agent refusal to localized copy', () => {
    const error = trpcError('This device is fixed to one or more workspace agents.', {
      code: DEVICE_BOUND_TO_FIXED_AGENT,
    });

    expect(getDeviceActionErrorMessage(error)).toBe('setting:devices.errors.boundToFixedAgent');
  });

  it('shows other server messages verbatim', () => {
    const error = trpcError('Only the enrolling member can change this device.');

    expect(getDeviceActionErrorMessage(error)).toBe(
      'Only the enrolling member can change this device.',
    );
  });

  it('falls back to the generic copy when the error has no message', () => {
    expect(getDeviceActionErrorMessage({ message: '  ' })).toBe('common:operationFailed');
    expect(getDeviceActionErrorMessage(undefined)).toBe('common:operationFailed');
  });
});

describe('getDeviceShareErrorView', () => {
  it('keeps the fixed-agent refusal as the summary', () => {
    const error = trpcError('fixed', { code: DEVICE_BOUND_TO_FIXED_AGENT });

    expect(getDeviceShareErrorView(error, 'Mac')).toEqual({
      summary: 'setting:devices.errors.boundToFixedAgent',
    });
  });

  it('shows a retry line and folds the raw server message into detail', () => {
    const error = trpcError('Device went offline');

    expect(getDeviceShareErrorView(error, 'Mac')).toEqual({
      detail: 'Device went offline',
      summary: 'setting:devices.share.failedRetry',
    });
  });

  it('omits detail when the error carries no message', () => {
    expect(getDeviceShareErrorView(undefined, 'Mac')).toEqual({
      detail: undefined,
      summary: 'setting:devices.share.failedRetry',
    });
  });
});

describe('own device limit refusal', () => {
  const personalFull = trpcError('You already have 1 of the 1 devices your plan allows.', {
    code: OWN_DEVICE_LIMIT_REACHED,
    count: 1,
    limit: 1,
    scope: 'personal',
  });
  const workspaceFull = trpcError('This workspace already has 5 of the 5 devices.', {
    code: OWN_DEVICE_LIMIT_REACHED,
    count: 5,
    limit: 5,
    scope: 'workspace',
  });

  it('names the plan limit of the pool that is full', () => {
    expect(getDeviceActionErrorMessage(personalFull)).toBe(
      'setting:devices.errors.ownDeviceLimitReached(1)',
    );
    expect(getDeviceActionErrorMessage(workspaceFull)).toBe(
      'setting:devices.errors.workspaceDeviceLimitReached(5)',
    );
  });

  it('shows it as the share dialog summary', () => {
    expect(getDeviceShareErrorView(workspaceFull, 'Team')).toEqual({
      ownDeviceLimitScope: 'workspace',
      summary: 'setting:devices.errors.workspaceDeviceLimitReached(5)',
    });
  });
});

import { getErrorCodeSpec } from '@lobechat/model-runtime/errors';
import { ChatErrorType, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { isDeviceUnavailableFailure } from '../../goal/recoveryPolicy';
import { isDeviceNotConnected, resolveDeviceDispatchError } from './deviceDispatchError';

const managed = { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };
const user = { identitySource: 'machine-id' };

const typeOf = (params: Parameters<typeof resolveDeviceDispatchError>[0]) =>
  resolveDeviceDispatchError(params).errorType;

describe('resolveDeviceDispatchError', () => {
  it.each([
    ['DEVICE_OFFLINE', 'DeviceOffline', 'ManagedDeviceUnreachable', 'DeviceOffline'],
    [
      'DEVICE_CHANNEL_UNAVAILABLE (HTTP 503)',
      'DeviceOffline',
      'ManagedDeviceUnreachable',
      'DeviceOffline',
    ],
    [
      '{"error":"DEVICE_NOT_FOUND","success":false}',
      'DeviceOffline',
      'ManagedDeviceUnreachable',
      'DeviceBindingStale',
    ],
    [
      '{"error":"NO_CAPABLE_CONNECTION","clientKinds":["desktop"],"channels":["cli"]}',
      'DeviceClientUnsupported',
      'ManagedDeviceUnreachable',
      'DeviceClientUnsupported',
    ],
    [
      '{"error":"TIMEOUT","success":false}',
      'DeviceResponseTimeout',
      'ManagedDeviceResponseTimeout',
      'DeviceResponseTimeout',
    ],
  ])('tells whose device failed with %s', (raw, onUser, onManaged, onMissing) => {
    expect(typeOf({ device: user, raw })).toBe(onUser);
    expect(typeOf({ device: managed, raw })).toBe(onManaged);
    expect(typeOf({ device: null, raw })).toBe(onMissing);
  });

  it.each([
    ['DEVICE_GATEWAY_ERROR: socket hang up', 'DeviceGatewayError'],
    ['DEVICE_GATEWAY_RATE_LIMITED (HTTP 429)', 'DeviceGatewayRateLimited'],
    ['DEVICE_GATEWAY_REJECTED (HTTP 400)', 'DeviceGatewayRejected'],
    ['DEVICE_GATEWAY_UNAUTHORIZED (HTTP 401)', 'DeviceGatewayRejected'],
    ['DEVICE_GATEWAY_UNREACHABLE: connection refused', 'DeviceGatewayUnreachable'],
    ['DEVICE_REJECTED: signed in to another account', 'DeviceRejected'],
    ['GATEWAY_NOT_CONFIGURED', 'DeviceGatewayNotConfigured'],
  ])('names %s the same on every device', (raw, expected) => {
    for (const device of [managed, null, user]) expect(typeOf({ device, raw })).toBe(expected);
  });

  it('gives a cloud device a C reference and a machine of the user an E reference', () => {
    for (const raw of ['DEVICE_OFFLINE', 'DEVICE_NOT_FOUND', 'DEVICE_RESPONSE_TIMEOUT']) {
      expect(getErrorCodeSpec(String(typeOf({ device: managed, raw })))).toMatchObject({
        attribution: 'system',
        cloudOnly: true,
        countAsFailure: true,
      });
      const own = getErrorCodeSpec(String(typeOf({ device: user, raw })));
      expect(own).toMatchObject({ attribution: 'user', countAsFailure: false });
      expect(own?.cloudOnly).toBeUndefined();
    }
  });

  it('does not take a failed registry read for a removed device', () => {
    expect(typeOf({ device: undefined, raw: 'DEVICE_NOT_FOUND' })).toBe('DeviceOffline');
  });

  it('keeps the raw code next to the type that groups it', () => {
    expect(
      resolveDeviceDispatchError({ device: user, raw: 'DEVICE_CHANNEL_UNAVAILABLE (HTTP 503)' })
        .dispatchCode,
    ).toBe('DEVICE_CHANNEL_UNAVAILABLE');
  });

  it('never tells the owner of a cloud device to open the desktop app', () => {
    for (const raw of ['DEVICE_OFFLINE', 'DEVICE_NOT_FOUND', 'DEVICE_RESPONSE_TIMEOUT'])
      expect(resolveDeviceDispatchError({ device: managed, raw }).message).not.toMatch(
        /desktop app|`lh`/,
      );
  });

  it('counts a failed wake only when the device really had no connection', () => {
    expect(typeOf({ device: managed, raw: 'DEVICE_OFFLINE', wakeFailure: 'timeout' })).toBe(
      'ManagedDeviceWakeFailed',
    );
    expect(
      typeOf({ device: managed, raw: 'DEVICE_RESPONSE_TIMEOUT', wakeFailure: 'timeout' }),
    ).toBe('ManagedDeviceResponseTimeout');
    expect(typeOf({ device: managed, raw: 'DEVICE_REJECTED: no', wakeFailure: 'funds' })).toBe(
      'DeviceRejected',
    );
  });

  it('shows a share visitor only the type written for visitors when the device is away', () => {
    for (const raw of ['DEVICE_OFFLINE', 'DEVICE_NOT_FOUND', 'GATEWAY_NOT_CONFIGURED'])
      expect(
        resolveDeviceDispatchError({ device: managed, isShareVisitor: true, raw }),
      ).toMatchObject({
        errorType: ChatErrorType.ShareHeteroDeviceUnavailable,
        message: ChatErrorType.ShareHeteroDeviceUnavailable,
      });
  });

  it.each(['spawn failed', undefined, '{"error":"UNKNOWN_DEVICE_ERROR"}'])(
    'keeps the generic type for an unknown failure: %s',
    (raw) => {
      expect(typeOf({ device: managed, raw })).toBe(ChatErrorType.ServerAgentRuntimeError);
    },
  );

  // A Goal waits for a device that is away instead of spending an attempt, and it reads that
  // from the message.
  it('keeps every unconnected device recognisable to Goal recovery', () => {
    const wakeFailures = [undefined, 'timeout', 'provider_error', 'funds', 'quota'] as const;
    for (const device of [managed, null, user])
      for (const wakeFailure of device === managed ? wakeFailures : [undefined])
        for (const raw of ['DEVICE_OFFLINE', 'DEVICE_NOT_FOUND', 'DEVICE_CHANNEL_UNAVAILABLE']) {
          const { message } = resolveDeviceDispatchError({ device, raw, wakeFailure });
          expect(isDeviceUnavailableFailure(message), message).toBe(true);
        }
    const { message } = resolveDeviceDispatchError({
      device: managed,
      raw: 'DEVICE_RESPONSE_TIMEOUT',
    });
    expect(isDeviceUnavailableFailure(message)).toBe(false);
  });
});

describe('isDeviceNotConnected', () => {
  it('covers only failures that prove the device has no connection', () => {
    expect(isDeviceNotConnected('DEVICE_NOT_FOUND (HTTP 404)')).toBe(true);
    expect(isDeviceNotConnected('DEVICE_RESPONSE_TIMEOUT')).toBe(false);
    expect(isDeviceNotConnected('GATEWAY_NOT_CONFIGURED')).toBe(false);
    expect(isDeviceNotConnected()).toBe(false);
  });
});

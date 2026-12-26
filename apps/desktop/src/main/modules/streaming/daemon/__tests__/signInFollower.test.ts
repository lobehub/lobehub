import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { followSignIn, SIGN_OUT_GRACE_MS } from '../signInFollower';

const fakeClient = (token = 't1') =>
  Object.assign(new EventEmitter(), {
    credentials: { gatewayUrl: 'wss://gw', serverUrl: 'https://app', token, userId: 'u1' },
    currentDeviceId: 'mac',
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('followSignIn', () => {
  it('shares the sign-in and every new token', () => {
    const client = fakeClient();
    const setGateway = vi.fn();
    followSignIn(client as never, { connectionStatus: () => 'connected', setGateway });
    expect(setGateway).toHaveBeenLastCalledWith({
      deviceId: 'mac',
      gatewayUrl: 'wss://gw',
      serverUrl: 'https://app',
      token: 't1',
      userId: 'u1',
    });
    client.credentials.token = 't2';
    client.emit('token_changed', 't2');
    expect(setGateway).toHaveBeenLastCalledWith(expect.objectContaining({ token: 't2' }));
  });

  it('keeps the daemon signed in while the app replaces its client', () => {
    const client = fakeClient();
    const setGateway = vi.fn();
    followSignIn(client as never, { connectionStatus: () => 'reconnecting', setGateway });
    client.emit('status_changed', 'disconnected');
    vi.advanceTimersByTime(SIGN_OUT_GRACE_MS);
    expect(setGateway).not.toHaveBeenCalledWith(undefined);
  });

  it('signs the daemon out when the app disconnects for good', () => {
    const client = fakeClient();
    const setGateway = vi.fn();
    let status = 'connected';
    followSignIn(client as never, { connectionStatus: () => status, setGateway });
    client.emit('status_changed', 'disconnected');
    status = 'disconnected';
    vi.advanceTimersByTime(SIGN_OUT_GRACE_MS);
    expect(setGateway).toHaveBeenLastCalledWith(undefined);
  });

  it('shares nothing without a signed-in user', () => {
    const client = fakeClient();
    client.credentials.userId = undefined as never;
    const setGateway = vi.fn();
    followSignIn(client as never, { connectionStatus: () => 'connected', setGateway });
    expect(setGateway).not.toHaveBeenCalled();
  });
});

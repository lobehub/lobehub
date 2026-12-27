import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNativeStreaming, mergePublishing, nativeStreamEnabled } from '../nativeStreaming';

describe('nativeStreamEnabled', () => {
  it('is on only on macOS with the switch set', () => {
    expect(nativeStreamEnabled({ LOBEHUB_NATIVE_STREAM: '1' }, 'darwin')).toBe(true);
    expect(nativeStreamEnabled({}, 'darwin')).toBe(false);
    expect(nativeStreamEnabled({ LOBEHUB_NATIVE_STREAM: '1' }, 'win32')).toBe(false);
  });
});

describe('mergePublishing', () => {
  it('shows both publishers in one indicator, oldest first', () => {
    expect(
      mergePublishing(
        [{ id: 'e', startedAt: 2, viewerName: 'iPad' }],
        [{ id: 'n', startedAt: 1, viewerName: 'Air' }],
      ).map((session) => session.id),
    ).toEqual(['n', 'e']);
  });
});

describe('createNativeStreaming', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const viewers = { air: { grantedAt: 1, hash: 'h', name: 'Air' } };
    const deps = {
      appVersion: '2.4.0',
      authorize: vi.fn(async (_viewer: string, _name: string, _credential?: string) => ({
        credential: 'c',
        granted: true,
      })),
      env: { LOBEHUB_STREAM_HELPER: '/dev/helper' },
      log: vi.fn(),
      onLocalNetworkDenied: vi.fn(),
      onPermissionNeeded: vi.fn(),
      onPublishing: vi.fn(),
      openApp: vi.fn(),
      resourcesPath: '/Applications/LobeHub.app/Contents/Resources',
      spawn: vi.fn(),
      userDataDir: '/tmp/ud',
      viewers: vi.fn((): Record<string, (typeof viewers)['air']> => viewers),
    };
    return { deps, native: createNativeStreaming(deps) };
  };

  it('starts the helper from its override path with the app version', async () => {
    const { deps, native } = make();
    native.supervisor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.spawn).toHaveBeenCalledWith('/dev/helper', {
      socket: '/tmp/ud/stream-helper/helper.sock',
      version: '2.4.0',
    });
  });

  it('asks the helper to open the viewer app it makes for another Mac', () => {
    const { deps, native } = make();
    const openViewer = vi.spyOn(native.supervisor, 'openViewer').mockReturnValue(true);
    expect(native.openViewer({ deviceId: 'air', deviceName: 'Air', relayOnly: true })).toEqual({
      sessionId: 'native:air',
    });
    expect(openViewer).toHaveBeenCalledWith({ deviceId: 'air', name: 'Air', relayOnly: true });
    expect(deps.openApp).not.toHaveBeenCalled();
  });

  it('opens the viewer template directly while there is no helper to ask', () => {
    const { deps, native } = make();
    expect(native.openViewer({ deviceId: 'air', deviceName: 'Air', relayOnly: true })).toEqual({
      sessionId: 'native:air',
    });
    expect(deps.openApp).toHaveBeenCalledWith([
      '-n',
      '/Applications/LobeHub.app/Contents/Helpers/LobeHub Remote.app',
      '--args',
      '--device',
      'air',
      '--socket',
      '/tmp/ud/stream-helper/viewer.sock',
      '--name',
      'Air',
      '--relay-only',
    ]);
  });

  it('refreshes the unattended viewers after each consent, which may have issued one', async () => {
    const { deps, native } = make();
    const setViewers = vi.spyOn(native.supervisor, 'setViewers');
    const authorize = (
      native.supervisor as unknown as { deps: { authorize: typeof deps.authorize } }
    ).deps.authorize;
    await expect(authorize('air', 'Air', undefined)).resolves.toEqual({
      credential: 'c',
      granted: true,
    });
    expect(deps.authorize).toHaveBeenCalledWith('air', 'Air', undefined);
    expect(setViewers).toHaveBeenLastCalledWith({ air: { grantedAt: 1, hash: 'h', name: 'Air' } });
  });

  it('hands the helper the unattended viewers again when they change, so a revoked one is out', () => {
    const { deps, native } = make();
    const setViewers = vi.spyOn(native.supervisor, 'setViewers');
    deps.viewers.mockReturnValue({});
    native.viewersChanged();
    expect(setViewers).toHaveBeenLastCalledWith({});
  });

  it('follows the personal connection sign-in', () => {
    const { native } = make();
    const setGateway = vi.spyOn(native.supervisor, 'setGateway');
    const client = Object.assign(new EventEmitter(), {
      credentials: { gatewayUrl: 'wss://gw', serverUrl: 'https://app', token: 't', userId: 'u' },
      currentDeviceId: 'mac',
    });
    native.follow(client as never, () => 'connected');
    expect(setGateway).toHaveBeenCalledWith({
      deviceId: 'mac',
      gatewayUrl: 'wss://gw',
      serverUrl: 'https://app',
      token: 't',
      userId: 'u',
    });
  });
});

import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNativeStreaming, mergePublishing, nativeStreamEnabled } from '../nativeStreaming';
import type { NativeHelperSupervisorDeps } from '../supervisor';

describe('nativeStreamEnabled', () => {
  it('is on on a Mac whose app has the helper', () => {
    const has = () => true;
    const release = '27.3.0';
    expect(nativeStreamEnabled({}, 'darwin', has, release)).toBe(true);
    // A build without the helper: the Electron streaming.
    expect(nativeStreamEnabled({}, 'darwin', () => false, release)).toBe(false);
    // Elsewhere there is no native streaming.
    expect(nativeStreamEnabled({}, 'win32', has, release)).toBe(false);
  });

  it('keeps the Electron streaming on a Mac older than the helper needs (macOS 14.2)', () => {
    const has = () => true;
    expect(nativeStreamEnabled({}, 'darwin', has, '23.1.0')).toBe(false);
    expect(nativeStreamEnabled({}, 'darwin', has, '22.6.0')).toBe(false);
    expect(nativeStreamEnabled({}, 'darwin', has, '23.2.0')).toBe(true);
    expect(nativeStreamEnabled({}, 'darwin', has, '27.3.0')).toBe(true);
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
    const viewers = { air: { grantedAt: 1, hash: 'h', name: 'Air', publicKey: 'k' } };
    const deps = {
      appVersion: '2.4.0',
      authorize: vi.fn(async (_viewer: string, _name: string, _credential?: string) => ({
        credential: 'c',
        granted: true,
      })),
      env: { LOBEHUB_STREAM_HELPER: '/dev/helper' },
      log: vi.fn(),
      onLocalNetworkDenied: vi.fn(),
      onPeerIdentity: vi.fn(),
      onPermissionNeeded: vi.fn(),
      onPublishing: vi.fn(),
      openApp: vi.fn(),
      peerIdentities: vi.fn(() => ({})),
      resourcesPath: '/Applications/LobeHub.app/Contents/Resources',
      saveViewerCredential: vi.fn(),
      signStreamIdentity: vi.fn(() => undefined),
      spawn: vi.fn(),
      userDataDir: '/tmp/ud',
      viewerCredentials: vi.fn((): Record<string, string> => ({ air: 'kept' })),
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

  it("keeps a credential another Mac issued and gives the helper the app's set", () => {
    const { deps, native } = make();
    const send = vi.spyOn(native.supervisor, 'setViewerCredentials');
    // The helper reports one: the app stores it, then the helper gets every credential back.
    (
      native.supervisor as unknown as {
        deps: { onViewerCredential: (d: string, c: string) => void };
      }
    ).deps.onViewerCredential('mini', 'issued');
    expect(deps.saveViewerCredential).toHaveBeenCalledWith('mini', 'issued');
    expect(send).toHaveBeenLastCalledWith({ air: 'kept' });
  });

  it('opens another Mac at one of its Simulators', () => {
    const { deps, native } = make();
    const openViewer = vi.spyOn(native.supervisor, 'openViewer').mockReturnValue(true);
    native.openViewer({ deviceId: 'air', deviceName: 'Air', udid: 'SIM-1' });
    expect(openViewer).toHaveBeenCalledWith({ deviceId: 'air', name: 'Air', udid: 'SIM-1' });
    openViewer.mockReturnValue(false);
    native.openViewer({ deviceId: 'air', deviceName: 'Air', udid: 'SIM-1' });
    expect(deps.openApp).toHaveBeenLastCalledWith(expect.arrayContaining(['--udid', 'SIM-1']));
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
    const authorize = (native.supervisor as unknown as { deps: NativeHelperSupervisorDeps }).deps
      .authorize;
    const onCode = () => {};
    const ended = new AbortController().signal;
    await expect(
      authorize('air', 'Air', undefined, { status: 'unsigned' }, onCode, ended),
    ).resolves.toEqual({
      credential: 'c',
      granted: true,
    });
    expect(deps.authorize).toHaveBeenCalledWith(
      'air',
      'Air',
      undefined,
      { status: 'unsigned' },
      onCode,
      ended,
    );
    expect(setViewers).toHaveBeenLastCalledWith({
      air: { grantedAt: 1, hash: 'h', name: 'Air', publicKey: 'k' },
    });
  });

  it('hands the helper the unattended viewers again when they change, so a revoked one is out', () => {
    const { deps, native } = make();
    const setViewers = vi.spyOn(native.supervisor, 'setViewers');
    deps.viewers.mockReturnValue({});
    native.viewersChanged();
    expect(setViewers).toHaveBeenLastCalledWith({});
  });

  it('hands the helper the credentials this device keeps now, as a pairing saves one', () => {
    const { deps, native } = make();
    const setViewerCredentials = vi.spyOn(native.supervisor, 'setViewerCredentials');
    deps.viewerCredentials.mockReturnValue({ studio: 'paired' });
    native.credentialsChanged();
    expect(setViewerCredentials).toHaveBeenLastCalledWith({ studio: 'paired' });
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

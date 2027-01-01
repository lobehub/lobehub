import type { StreamIdentity, StreamIdentityFields } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import type { DesktopConsentResult } from '../../consent/desktopConsent';
import type { PublishingSessionInfo } from '../../consent/publishingPresence';
import type { AppToHelper, HelperToApp } from '../protocol';
import { NATIVE_HELPER_PROTOCOL } from '../protocol';
import { NativeHelperSupervisor } from '../supervisor';

const fakeLink = () => {
  const messages = new Set<(m: HelperToApp) => void>();
  const closes = new Set<() => void>();
  const sent: AppToHelper[] = [];
  return {
    close: vi.fn(() => closes.forEach((l) => l())),
    hangUp: () => closes.forEach((l) => l()),
    onClose: (l: () => void) => closes.add(l),
    onMessage: (l: (m: HelperToApp) => void) => messages.add(l),
    say: (m: HelperToApp) => messages.forEach((l) => l(m)),
    send: (m: AppToHelper) => sent.push(m),
    sent,
  };
};

const CONFIG = {
  deviceId: 'mac',
  gatewayUrl: 'wss://gw',
  serverUrl: 'https://app',
  token: 't',
  userId: 'u',
};

type Link = ReturnType<typeof fakeLink>;
let connect: Mock<() => Promise<Link | undefined>>;
let spawn: Mock<() => void>;
let authorize: Mock<
  (id: string, name: string, credential?: string) => Promise<DesktopConsentResult>
>;
let onPublishing: Mock<(sessions: PublishingSessionInfo[]) => void>;
let onPermissionNeeded: Mock<
  (permission: 'accessibility' | 'inputMonitoring' | 'localNetwork' | 'screen') => void
>;
let onViewerCredential: Mock<(deviceId: string, credential: string) => void>;
let onPeerIdentity: Mock<(deviceId: string, publicKey: string, verified?: 'code') => void>;
let authorizeSimulator: Mock<
  (
    id: string,
    name: string,
    identity: unknown,
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<{ granted: boolean }>
>;
let authorizePair: Mock<
  (
    id: string,
    name: string,
    identity: unknown,
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<DesktopConsentResult>
>;
let signStreamIdentity: Mock<(fields: StreamIdentityFields) => StreamIdentity | undefined>;

const make = () =>
  new NativeHelperSupervisor({
    appVersion: 'core-2',
    authorize,
    authorizePair,
    authorizeSimulator,
    connect,
    log: () => {},
    onLocalNetworkDenied: vi.fn(),
    onPeerIdentity,
    onPermissionNeeded,
    onPublishing,
    onViewerCredential,
    retryDelayMs: 100,
    signStreamIdentity,
    spawn,
    spawnTimeoutMs: 1000,
  });

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  connect = vi.fn(async (): Promise<Link | undefined> => undefined);
  spawn = vi.fn();
  authorize = vi.fn(async (): Promise<DesktopConsentResult> => ({ granted: true }));
  onPublishing = vi.fn();
  onPermissionNeeded = vi.fn();
  onViewerCredential = vi.fn();
  onPeerIdentity = vi.fn();
  authorizeSimulator = vi.fn(async () => ({ granted: true }));
  authorizePair = vi.fn(async () => ({ credential: 'paired', granted: true }));
  signStreamIdentity = vi.fn(() => ({
    publicKey: 'K'.repeat(43),
    sig: 'S'.repeat(86),
    v: 1 as const,
  }));
});

afterEach(() => vi.useRealTimers());

describe('NativeHelperSupervisor stream identity', () => {
  const attached = async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    return { link, supervisor };
  };
  const signRequest = {
    fields: {
      fingerprint: 'sha-256 AB:CD',
      peerDeviceId: 'air',
      role: 'publisher' as const,
      sessionId: 's-1',
    },
    requestId: 7,
    type: 'sign-request' as const,
  };

  it('tells the helper it signs and checks stream identities', async () => {
    const { link } = await attached();
    expect(link.sent[0]).toMatchObject({ features: ['stream-identity'], type: 'hello' });
  });

  it('signs the fields of a session as this device, and answers the request', async () => {
    const { link, supervisor } = await attached();
    supervisor.setGateway(CONFIG);
    link.say(signRequest);
    await flush();
    expect(signStreamIdentity).toHaveBeenCalledWith({ ...signRequest.fields, ownDeviceId: 'mac' });
    expect(link.sent.at(-1)).toEqual({
      identity: { publicKey: 'K'.repeat(43), sig: 'S'.repeat(86), v: 1 },
      requestId: 7,
      type: 'sign-result',
    });
  });

  it('refuses to sign while signed out, or without an identity', async () => {
    const { link, supervisor } = await attached();
    link.say(signRequest);
    await flush();
    expect(link.sent.at(-1)).toEqual({ error: 'signed_out', requestId: 7, type: 'sign-result' });
    expect(signStreamIdentity).not.toHaveBeenCalled();

    supervisor.setGateway(CONFIG);
    signStreamIdentity.mockImplementationOnce(() => undefined);
    link.say(signRequest);
    await flush();
    expect(link.sent.at(-1)).toEqual({ error: 'no_identity', requestId: 7, type: 'sign-result' });

    signStreamIdentity.mockImplementationOnce(() => {
      throw new Error('keychain locked');
    });
    link.say(signRequest);
    await flush();
    expect(link.sent.at(-1)).toEqual({ error: 'no_identity', requestId: 7, type: 'sign-result' });
  });

  it('keeps the keys the helper pinned, and hands it every pinned key again on reconnect', async () => {
    const { link, supervisor } = await attached();
    link.say({ deviceId: 'air', publicKey: 'P'.repeat(43), type: 'peer-identity' });
    expect(onPeerIdentity).toHaveBeenCalledWith('air', 'P'.repeat(43), undefined);

    const identities = {
      air: { pinnedAt: 1, publicKey: 'P'.repeat(43), verified: 'tofu' as const },
    };
    supervisor.setPeerIdentities(identities);
    expect(link.sent.at(-1)).toEqual({ identities, type: 'peer-identities' });

    const next = fakeLink();
    connect.mockResolvedValueOnce(next);
    link.hangUp();
    await vi.advanceTimersByTimeAsync(100);
    await flush();
    expect(next.sent).toContainEqual({ identities, type: 'peer-identities' });
  });

  it('asks about the desktop with what the viewer signature showed, and tells the helper to show the digits', async () => {
    authorize.mockImplementationOnce(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return { granted: true };
    });
    const { link } = await attached();
    const identity = {
      pairingCode: '503091',
      peerKey: 'P'.repeat(43),
      status: 'verified' as const,
    };
    link.say({
      identity,
      requestId: 3,
      type: 'consent-request',
      viewerDeviceId: 'laptop',
      viewerName: 'Laptop',
    });
    await flush();
    expect(authorize).toHaveBeenCalledWith(
      'laptop',
      'Laptop',
      undefined,
      identity,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(link.sent).toContainEqual({
      requestId: 3,
      state: 'confirm-code',
      type: 'consent-progress',
    });
  });

  it('closes a consent dialog whose session ended, and every one when the helper goes away', async () => {
    const signals: AbortSignal[] = [];
    authorize.mockImplementation((...args: unknown[]) => {
      signals.push(args[5] as AbortSignal);
      return new Promise<DesktopConsentResult>(() => {});
    });
    const { link } = await attached();
    const ask = (requestId: number) =>
      link.say({
        requestId,
        type: 'consent-request',
        viewerDeviceId: 'laptop',
        viewerName: 'Laptop',
      });
    ask(3);
    ask(4);
    await flush();
    link.say({ requestId: 3, type: 'consent-cancel' });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    link.hangUp();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
  });

  it('asks about Simulators when the helper asks for them, with what the viewer signature showed', async () => {
    authorizeSimulator.mockResolvedValueOnce({ granted: false });
    const { link } = await attached();
    const identity = { peerKey: 'P'.repeat(43), status: 'verified' as const };
    link.say({
      identity,
      requestId: 8,
      scope: 'simulator',
      type: 'consent-request',
      viewerDeviceId: 'air',
      viewerName: 'Air',
    });
    await flush();
    expect(authorize).not.toHaveBeenCalled();
    expect(authorizeSimulator).toHaveBeenCalledWith(
      'air',
      'Air',
      identity,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(link.sent).toContainEqual({ granted: false, requestId: 8, type: 'consent-result' });
  });

  it('asks to pair when the helper asks for a pairing, and hands the viewer its credential', async () => {
    const { link } = await attached();
    const identity = {
      pairingCode: '503091',
      peerKey: 'P'.repeat(43),
      status: 'verified' as const,
    };
    link.say({
      identity,
      requestId: 9,
      scope: 'pair',
      type: 'consent-request',
      viewerDeviceId: 'air',
      viewerName: 'Air',
    });
    await flush();
    expect(authorize).not.toHaveBeenCalled();
    expect(authorizeSimulator).not.toHaveBeenCalled();
    expect(authorizePair).toHaveBeenCalledWith(
      'air',
      'Air',
      identity,
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(link.sent).toContainEqual({
      credential: 'paired',
      granted: true,
      requestId: 9,
      type: 'consent-result',
    });
  });

  it('keeps the key a viewer of the helper trusted again after the digits were compared', async () => {
    const { link } = await attached();
    link.say({
      deviceId: 'studio',
      publicKey: 'Q'.repeat(43),
      type: 'peer-identity',
      verified: 'code',
    });
    expect(onPeerIdentity).toHaveBeenCalledWith('studio', 'Q'.repeat(43), 'code');
  });
});

describe('NativeHelperSupervisor', () => {
  it('guides the person at this Mac to the permission the helper lacks', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    link.say({
      helperVersion: 'core-2',
      pid: 7,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    link.say({ permission: 'accessibility', type: 'permission-needed' });
    expect(onPermissionNeeded).toHaveBeenCalledWith('accessibility');
  });

  it('guides to Input Monitoring when a viewer asks for the system keys', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    link.say({
      helperVersion: 'core-2',
      pid: 7,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    link.say({ permission: 'inputMonitoring', type: 'permission-needed' });
    expect(onPermissionNeeded).toHaveBeenCalledWith('inputMonitoring');
  });

  it('guides to Local Network from the permissions window', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    link.say({
      helperVersion: 'core-2',
      pid: 7,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    link.say({ permission: 'localNetwork', type: 'permission-needed' });
    expect(onPermissionNeeded).toHaveBeenCalledWith('localNetwork');
  });

  it("asks the helper for the permissions window in LobeHub's language, only while one is there", async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    expect(supervisor.showPermissions('zh-CN')).toBe(false);
    supervisor.start();
    await flush();
    expect(supervisor.showPermissions('zh-CN')).toBe(true);
    expect(link.sent.at(-1)).toEqual({ locale: 'zh-CN', type: 'show-permissions' });
  });

  it('gives the helper what other Macs issued this device, and keeps what one issues', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.setViewerCredentials({ air: 'kept' });
    supervisor.start();
    await flush();
    expect(link.sent).toContainEqual({ credentials: { air: 'kept' }, type: 'viewer-credentials' });
    link.say({ credential: 'issued', deviceId: 'mini', type: 'viewer-credential' });
    expect(onViewerCredential).toHaveBeenCalledWith('mini', 'issued');
    supervisor.setViewerCredentials({ air: 'kept', mini: 'issued' });
    expect(link.sent.at(-1)).toEqual({
      credentials: { air: 'kept', mini: 'issued' },
      type: 'viewer-credentials',
    });
  });

  it('says whether a helper is there to show another Mac', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    expect(supervisor.isAttached).toBe(false);
    supervisor.start();
    await flush();
    expect(supervisor.isAttached).toBe(true);
    link.hangUp();
    expect(supervisor.isAttached).toBe(false);
  });

  it('uses a helper that is already running', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.setGateway(CONFIG);
    supervisor.setViewers({});
    supervisor.start();
    await flush();
    expect(spawn).not.toHaveBeenCalled();
    expect(link.sent).toEqual([
      {
        appVersion: 'core-2',
        features: ['stream-identity'],
        protocol: NATIVE_HELPER_PROTOCOL,
        type: 'hello',
      },
      { config: CONFIG, type: 'gateway' },
      { type: 'viewers', viewers: {} },
    ]);
  });

  it('starts a helper once and waits for it to listen', async () => {
    const link = fakeLink();
    connect
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(link);
    make().start();
    await flush();
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(100);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(link.sent[0]).toMatchObject({ type: 'hello' });
  });

  it('starts another helper when the first never listens', async () => {
    make().start();
    await flush();
    await vi.advanceTimersByTimeAsync(1200);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('stays off the native helper when the one it starts speaks another protocol', async () => {
    // A core update changed the app↔helper protocol; the helper inside the app is the old one.
    const left = fakeLink();
    const bundled = fakeLink();
    connect
      .mockResolvedValueOnce(left)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(bundled);
    const supervisor = make();
    supervisor.start();
    await flush();
    const other = {
      helperVersion: 'core-2',
      pid: 1,
      protocol: NATIVE_HELPER_PROTOCOL + 1,
      type: 'welcome',
    } as const;
    // One left running from before the update retires, and the app starts its own.
    left.say(other);
    left.hangUp();
    await vi.advanceTimersByTimeAsync(100);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    // Its own speaks the other protocol too: no more helpers, streaming stays on Electron.
    bundled.say(other);
    bundled.hangUp();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(supervisor.isAttached).toBe(false);
  });

  it('hangs up on a Windows publisher of another protocol and asks again later', async () => {
    const older = fakeLink();
    const matching = fakeLink();
    connect.mockResolvedValueOnce(older).mockResolvedValueOnce(matching);
    const onStateChange = vi.fn();
    const supervisor = new NativeHelperSupervisor({
      appVersion: '2.4.0',
      authorize,
      checkHelperVersion: false,
      connect,
      log: () => {},
      onLocalNetworkDenied: vi.fn(),
      onPermissionNeeded,
      onPublishing,
      onStateChange,
      onViewerCredential,
      retryDelayMs: 100,
      spawn,
      spawnTimeoutMs: Number.POSITIVE_INFINITY,
    });
    supervisor.start();
    await flush();
    older.say({
      helperVersion: '2.3.0',
      pid: 1,
      protocol: NATIVE_HELPER_PROTOCOL + 1,
      type: 'welcome',
    });
    // Nothing to start on Windows: the link is closed, the app says why, and tries again.
    expect(older.close).toHaveBeenCalled();
    expect(supervisor.speaksOtherProtocol).toBe(true);
    expect(supervisor.isAttached).toBe(false);
    expect(onStateChange).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    matching.say({
      helperVersion: '2.4.0',
      pid: 2,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    expect(supervisor.speaksOtherProtocol).toBe(false);
    expect(supervisor.isAttached).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('retires a helper started from other code', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    make().start();
    await flush();
    link.say({
      helperVersion: 'core-1',
      pid: 1,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    expect(link.sent).toContainEqual({ type: 'retire' });
  });

  it("answers consent requests with the app's own authorizer", async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    authorize.mockResolvedValueOnce({ credential: 'c', granted: true });
    make().start();
    await flush();
    link.say({
      requestId: 3,
      type: 'consent-request',
      viewerDeviceId: 'laptop',
      viewerName: 'Laptop',
    });
    await flush();
    expect(authorize).toHaveBeenCalledWith(
      'laptop',
      'Laptop',
      undefined,
      { status: 'unsigned' },
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(link.sent).toContainEqual({
      credential: 'c',
      granted: true,
      requestId: 3,
      type: 'consent-result',
    });
  });

  it('follows readiness and sessions, and reconnects after the helper goes away', async () => {
    const first = fakeLink();
    const second = fakeLink();
    connect.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const supervisor = make();
    supervisor.start();
    await flush();
    first.say({ ready: true, type: 'gateway-status' });
    first.say({ sessions: [{ id: 's', startedAt: 1, viewerName: 'Laptop' }], type: 'publishing' });
    expect(supervisor.isReady).toBe(true);
    expect(onPublishing).toHaveBeenLastCalledWith([
      { id: 's', startedAt: 1, viewerName: 'Laptop' },
    ]);

    first.hangUp();
    expect(supervisor.isReady).toBe(false);
    expect(onPublishing).toHaveBeenLastCalledWith([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(second.sent[0]).toMatchObject({ type: 'hello' });
  });

  it('ignores messages from the helper that do not parse', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    link.say({ ready: 'yes', type: 'gateway-status' } as never);
    link.say({ requestId: 'x', type: 'consent-request' } as never);
    await flush();
    expect(supervisor.isReady).toBe(false);
    expect(authorize).not.toHaveBeenCalled();
    link.say({ ready: true, type: 'gateway-status' });
    expect(supervisor.isReady).toBe(true);
  });

  it('keeps the sessions on a restart and stops them on a quit', async () => {
    const restartLink = fakeLink();
    connect.mockResolvedValueOnce(restartLink);
    const restarting = make();
    restarting.start();
    await flush();
    restarting.prepareQuit(true);
    expect(restartLink.sent.at(-1)).toEqual({ type: 'keep' });

    const quitLink = fakeLink();
    connect.mockResolvedValueOnce(quitLink);
    const quitting = make();
    quitting.start();
    await flush();
    quitting.prepareQuit(false);
    expect(quitLink.sent.at(-1)).toEqual({ type: 'stop' });

    quitLink.hangUp();
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('stops a helper on quit even before it has attached to it', async () => {
    const late = fakeLink();
    const supervisor = make();
    connect.mockResolvedValueOnce(late);
    supervisor.prepareQuit(false);
    await flush();
    expect(late.sent).toEqual([{ type: 'stop' }]);
    expect(late.close).toHaveBeenCalled();
  });

  it('leaves an unattached helper alone on a restart', async () => {
    const supervisor = make();
    supervisor.prepareQuit(true);
    await flush();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('NativeHelperSupervisor consent panel', () => {
  const content = {
    actions: [{ choice: 'deny' as const, label: 'Deny', tone: 'quiet' as const }],
    detail: 'd',
    expiresAt: 1,
    eyebrow: 'e',
    here: 'laptop' as const,
    message: 'm',
    platform: 'mac' as const,
    timer: '{s}',
    viewerChanged: false,
    windowTitle: 'w',
  };
  const attached = async (features?: string[]) => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.start();
    await flush();
    link.say({
      features,
      helperVersion: 'core-2',
      pid: 1,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    return { link, supervisor };
  };

  it('leaves the panel to the app when the helper does not draw it', async () => {
    const { supervisor } = await attached(['stream-identity']);
    expect(supervisor.showConsentPanel(content, new AbortController().signal)).toBeUndefined();
    expect(make().showConsentPanel(content, new AbortController().signal)).toBeUndefined();
  });

  it('has the helper show the panel and settles with what was pressed', async () => {
    const { link, supervisor } = await attached(['stream-identity', 'consent-panel']);
    const shown = supervisor.showConsentPanel(content, new AbortController().signal);
    expect(link.sent.at(-1)).toEqual({ content, requestId: 1, type: 'consent-show' });
    link.say({ choice: 'always', requestId: 1, type: 'consent-answer' });
    await expect(shown).resolves.toBe('always');
    // A second answer for the same panel changes nothing.
    link.say({ choice: 'deny', requestId: 1, type: 'consent-answer' });
  });

  it('closes the panel when asked to, and settles empty when the helper goes away', async () => {
    const { link, supervisor } = await attached(['consent-panel']);
    const controller = new AbortController();
    const closed = supervisor.showConsentPanel(content, controller.signal);
    controller.abort();
    await expect(closed).resolves.toBeUndefined();
    expect(link.sent.at(-1)).toEqual({ requestId: 1, type: 'consent-dismiss' });

    const orphaned = supervisor.showConsentPanel(content, new AbortController().signal);
    link.hangUp();
    await expect(orphaned).resolves.toBeUndefined();
    expect(supervisor.showConsentPanel(content, new AbortController().signal)).toBeUndefined();
  });
});

describe('NativeHelperSupervisor pairing from LobeHub Remote', () => {
  const attached = async (features?: string[]) => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const onPairStart = vi.fn();
    const onPairCancel = vi.fn();
    const supervisor = new NativeHelperSupervisor({
      appVersion: 'core-2',
      authorize,
      connect,
      log: () => {},
      onLocalNetworkDenied: vi.fn(),
      onPairCancel,
      onPairStart,
      onPermissionNeeded,
      onPublishing,
      onViewerCredential,
      spawn,
    });
    supervisor.start();
    await flush();
    link.say({
      features,
      helperVersion: 'core-2',
      pid: 1,
      protocol: NATIVE_HELPER_PROTOCOL,
      type: 'welcome',
    });
    return { link, onPairCancel, onPairStart, supervisor };
  };
  const state = { code: '110215', deviceId: 'air', sessionId: 's1', stage: 'code' as const };

  it('starts and cancels the pairings LobeHub Remote asks for', async () => {
    const { link, onPairCancel, onPairStart } = await attached(['remote-pair']);
    link.say({ deviceId: 'air', type: 'pair-start' });
    link.say({ sessionId: 's1', type: 'pair-cancel' });
    expect(onPairStart).toHaveBeenCalledWith('air');
    expect(onPairCancel).toHaveBeenCalledWith('s1');
  });

  it('tells a helper that shows pairings how they go, and no other', async () => {
    const { link, supervisor } = await attached(['remote-pair']);
    supervisor.pairStateChanged(state);
    expect(link.sent.at(-1)).toEqual({ ...state, type: 'pair-state' });

    const older = await attached(['stream-identity', 'consent-panel']);
    const before = older.link.sent.length;
    older.supervisor.pairStateChanged(state);
    expect(older.link.sent).toHaveLength(before);
  });
});

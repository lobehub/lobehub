import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import type { DesktopConsentResult } from '../../consent/desktopConsent';
import type { PublishingSessionInfo } from '../../consent/publishingPresence';
import type { AppToDaemon, DaemonToApp } from '../protocol';
import { STREAM_DAEMON_PROTOCOL } from '../protocol';
import { StreamDaemonSupervisor } from '../supervisor';

const fakeLink = () => {
  const messages = new Set<(m: DaemonToApp) => void>();
  const closes = new Set<() => void>();
  const sent: AppToDaemon[] = [];
  return {
    close: vi.fn(() => closes.forEach((l) => l())),
    hangUp: () => closes.forEach((l) => l()),
    onClose: (l: () => void) => closes.add(l),
    onMessage: (l: (m: DaemonToApp) => void) => messages.add(l),
    say: (m: DaemonToApp) => messages.forEach((l) => l(m)),
    send: (m: AppToDaemon) => sent.push(m),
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

const make = () =>
  new StreamDaemonSupervisor({
    appVersion: 'core-2',
    authorize,
    connect,
    log: () => {},
    onLocalNetworkDenied: vi.fn(),
    onPublishing,
    retryDelayMs: 100,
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
});

afterEach(() => vi.useRealTimers());

describe('StreamDaemonSupervisor', () => {
  it('uses a daemon that is already running', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    const supervisor = make();
    supervisor.setGateway(CONFIG);
    supervisor.setViewers({});
    supervisor.start();
    await flush();
    expect(spawn).not.toHaveBeenCalled();
    expect(link.sent).toEqual([
      { appVersion: 'core-2', protocol: STREAM_DAEMON_PROTOCOL, type: 'hello' },
      { config: CONFIG, type: 'gateway' },
      { type: 'viewers', viewers: {} },
    ]);
  });

  it('starts a daemon once and waits for it to listen', async () => {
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

  it('starts another daemon when the first never listens', async () => {
    make().start();
    await flush();
    await vi.advanceTimersByTimeAsync(1200);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('retires a daemon started from other code', async () => {
    const link = fakeLink();
    connect.mockResolvedValueOnce(link);
    make().start();
    await flush();
    link.say({
      daemonVersion: 'core-1',
      pid: 1,
      protocol: STREAM_DAEMON_PROTOCOL,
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
    expect(authorize).toHaveBeenCalledWith('laptop', 'Laptop', undefined);
    expect(link.sent).toContainEqual({
      credential: 'c',
      granted: true,
      requestId: 3,
      type: 'consent-result',
    });
  });

  it('follows readiness and sessions, and reconnects after the daemon goes away', async () => {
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

  it('stops a daemon on quit even before it has attached to it', async () => {
    const late = fakeLink();
    const supervisor = make();
    connect.mockResolvedValueOnce(late);
    supervisor.prepareQuit(false);
    await flush();
    expect(late.sent).toEqual([{ type: 'stop' }]);
    expect(late.close).toHaveBeenCalled();
  });

  it('leaves an unattached daemon alone on a restart', async () => {
    const supervisor = make();
    supervisor.prepareQuit(true);
    await flush();
    expect(connect).not.toHaveBeenCalled();
  });
});

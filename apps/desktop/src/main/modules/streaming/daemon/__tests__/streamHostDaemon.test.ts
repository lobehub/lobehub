import { createHash } from 'node:crypto';

import type { StreamSignalDeliveryMessage } from '@lobechat/device-gateway-client';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import type { HostCommand, HostEvent } from '../../host/hostCommands';
import type { AppToDaemon, DaemonGatewayConfig, DaemonToApp } from '../protocol';
import { STREAM_DAEMON_PROTOCOL } from '../protocol';
import {
  APP_CONSENT_TIMEOUT_MS,
  type DaemonGateway,
  ORPHAN_TIMEOUT_MS,
  StreamHostDaemon,
} from '../streamHostDaemon';

const CONFIG: DaemonGatewayConfig = {
  deviceId: 'mac',
  gatewayUrl: 'wss://gw',
  serverUrl: 'https://app',
  token: 't1',
  userId: 'u1',
};

const fakeGateway = () => {
  const signal = new Set<(m: StreamSignalDeliveryMessage) => void>();
  const ready = new Set<(r: boolean) => void>();
  return {
    close: vi.fn(),
    connected: true,
    deliver: (m: Partial<StreamSignalDeliveryMessage>) =>
      signal.forEach((l) => l(m as StreamSignalDeliveryMessage)),
    onReadyChange: (l: (r: boolean) => void) => ready.add(l),
    onStreamSignal: (l: (m: StreamSignalDeliveryMessage) => void) => signal.add(l),
    ready: (r: boolean) => ready.forEach((l) => l(r)),
    sendStreamSignal: vi.fn(),
    updateToken: vi.fn(),
  } satisfies DaemonGateway & Record<string, unknown>;
};

const fakeHost = () => {
  const listeners = new Set<(e: HostEvent) => void>();
  return {
    emit: (e: HostEvent) => listeners.forEach((l) => l(e)),
    kill: vi.fn(),
    onEvent: (l: (e: HostEvent) => void) => listeners.add(l),
    send: vi.fn<(c: HostCommand) => void>(),
  };
};

const fakeApp = () => {
  const messages = new Set<(m: AppToDaemon) => void>();
  const closes = new Set<() => void>();
  const sent: DaemonToApp[] = [];
  const link = {
    close: vi.fn(() => closes.forEach((l) => l())),
    onClose: (l: () => void) => closes.add(l),
    onMessage: (l: (m: AppToDaemon) => void) => messages.add(l),
    send: (m: DaemonToApp) => sent.push(m),
  };
  return {
    link,
    say: (m: AppToDaemon) => messages.forEach((l) => l(m)),
    sent,
    sentOf: <T extends DaemonToApp['type']>(type: T) =>
      sent.filter((m): m is Extract<DaemonToApp, { type: T }> => m.type === type),
  };
};

let gateways: ReturnType<typeof fakeGateway>[];
let hosts: ReturnType<typeof fakeHost>[];
let exit: Mock<(code: number) => void>;
let powerRelease: Mock<() => void>;
let powerStart: Mock<() => () => void>;

const makeDaemon = () =>
  new StreamHostDaemon({
    createGateway: () => {
      const g = fakeGateway();
      gateways.push(g);
      return g;
    },
    createHost: () => {
      const h = fakeHost();
      hosts.push(h);
      return h;
    },
    exit,
    log: () => {},
    power: { start: powerStart },
    version: '1.0.0',
  });

const attach = (daemon: StreamHostDaemon) => {
  const app = fakeApp();
  daemon.attachApp(app.link);
  app.say({ appVersion: '1.0.0', protocol: STREAM_DAEMON_PROTOCOL, type: 'hello' });
  return app;
};

/** A viewer opens a session and its peer connection comes up (consent follows its hello). */
const open = (gateway: ReturnType<typeof fakeGateway>, sessionId = 's1', viewer = 'laptop') => {
  gateway.deliver({ fromDeviceId: viewer, iceServers: [], kind: 'open', sessionId });
  hosts.at(-1)!.emit({ state: 'connected', type: 'peer-state' });
};

const consentResults = (host: ReturnType<typeof fakeHost>) =>
  host.send.mock.calls.map(([c]) => c).filter((c) => c.type === 'consent-result');

const flush = () => new Promise((r) => setImmediate(r));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  gateways = [];
  hosts = [];
  exit = vi.fn<(code: number) => void>();
  powerRelease = vi.fn<() => void>();
  powerStart = vi.fn<() => () => void>(() => powerRelease);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('StreamHostDaemon', () => {
  it('greets the app with its state', () => {
    const app = attach(makeDaemon());
    expect(app.sent).toEqual([
      {
        daemonVersion: '1.0.0',
        pid: process.pid,
        protocol: STREAM_DAEMON_PROTOCOL,
        type: 'welcome',
      },
      { ready: false, type: 'gateway-status' },
      { sessions: [], type: 'publishing' },
    ]);
  });

  it('retires when the app speaks another protocol', () => {
    const daemon = makeDaemon();
    const app = fakeApp();
    daemon.attachApp(app.link);
    app.say({ appVersion: '2.0.0', protocol: STREAM_DAEMON_PROTOCOL + 1, type: 'hello' });
    expect(app.link.close).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("connects with the app's sign-in and follows its token", () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    expect(gateways).toHaveLength(1);
    gateways[0].ready(true);
    expect(app.sentOf('gateway-status').at(-1)).toEqual({ ready: true, type: 'gateway-status' });

    app.say({ config: { ...CONFIG, token: 't2' }, type: 'gateway' });
    expect(gateways).toHaveLength(1);
    expect(gateways[0].updateToken).toHaveBeenCalledWith('t2');

    app.say({ type: 'gateway' });
    expect(gateways[0].close).toHaveBeenCalled();
    expect(app.sentOf('gateway-status').at(-1)).toEqual({ ready: false, type: 'gateway-status' });
  });

  it('asks the app for consent while it is attached', async () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0]);
    hosts[0].emit({ requestId: 7, type: 'consent-request', viewerName: 'Laptop' });
    expect(app.sentOf('consent-request')).toEqual([
      {
        credential: undefined,
        requestId: 1,
        type: 'consent-request',
        viewerDeviceId: 'laptop',
        viewerName: 'Laptop',
      },
    ]);
    app.say({ credential: 'new', granted: true, requestId: 1, type: 'consent-result' });
    await flush();
    expect(consentResults(hosts[0])).toEqual([
      { credential: 'new', granted: true, requestId: 7, type: 'consent-result' },
    ]);
  });

  it('lets only an unattended viewer in while the app is away', async () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    const hash = createHash('sha256').update('secret').digest('hex');
    app.say({ type: 'viewers', viewers: { laptop: { grantedAt: 1, hash, name: 'Laptop' } } });
    app.link.close();

    open(gateways[0], 's1', 'laptop');
    hosts[0].emit({
      credential: 'secret',
      requestId: 1,
      type: 'consent-request',
      viewerName: 'Laptop',
    });
    // Another device presenting that credential is not the viewer it was issued to.
    open(gateways[0], 's2', 'phone');
    hosts[1].emit({
      credential: 'secret',
      requestId: 1,
      type: 'consent-request',
      viewerName: 'Phone',
    });
    open(gateways[0], 's3', 'tablet');
    hosts[2].emit({ requestId: 1, type: 'consent-request', viewerName: 'Tablet' });
    await flush();
    open(gateways[0], 's4', 'laptop');
    hosts[3].emit({
      credential: 'guess',
      requestId: 1,
      type: 'consent-request',
      viewerName: 'Laptop',
    });
    await flush();

    expect(consentResults(hosts[0])).toMatchObject([{ granted: true }]);
    expect(consentResults(hosts[1])).toMatchObject([{ granted: false }]);
    expect(consentResults(hosts[2])).toMatchObject([{ granted: false }]);
    expect(consentResults(hosts[3])).toMatchObject([{ granted: false }]);
    expect(app.sentOf('consent-request')).toEqual([]);
  });

  it('refuses a consent request the app leaves unanswered or drops', async () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0], 's1');
    hosts[0].emit({ requestId: 1, type: 'consent-request', viewerName: 'Laptop' });
    vi.advanceTimersByTime(APP_CONSENT_TIMEOUT_MS);
    await flush();
    expect(consentResults(hosts[0])).toMatchObject([{ granted: false }]);

    open(gateways[0], 's2', 'phone');
    hosts[1].emit({ requestId: 1, type: 'consent-request', viewerName: 'Phone' });
    app.link.close();
    await flush();
    expect(consentResults(hosts[1])).toMatchObject([{ granted: false }]);
  });

  it('exits when no app attaches in time', () => {
    makeDaemon();
    vi.advanceTimersByTime(ORPHAN_TIMEOUT_MS - 1);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('keeps a session while the app restarts and ends it when the app never returns', () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0]);
    app.say({ type: 'keep' });
    app.link.close();

    vi.advanceTimersByTime(ORPHAN_TIMEOUT_MS / 2);
    const back = attach(daemon);
    vi.advanceTimersByTime(ORPHAN_TIMEOUT_MS);
    expect(exit).not.toHaveBeenCalled();
    expect(hosts[0].send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'stop' }));

    back.link.close();
    vi.advanceTimersByTime(ORPHAN_TIMEOUT_MS);
    expect(hosts[0].send).toHaveBeenCalledWith({ reason: 'host_app_gone', type: 'stop' });
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('ends everything when the user quits the app', () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0]);
    app.say({ type: 'stop' });
    expect(hosts[0].send).toHaveBeenCalledWith({ reason: 'host_app_quit', type: 'stop' });
    expect(gateways[0].close).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('retires only once no session is live', () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0]);
    app.say({ type: 'retire' });
    expect(exit).not.toHaveBeenCalled();
    gateways[0].deliver({ fromDeviceId: 'laptop', kind: 'close', sessionId: 's1' });
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('keeps the display awake and tells the app while someone watches', () => {
    const daemon = makeDaemon();
    const app = attach(daemon);
    app.say({ config: CONFIG, type: 'gateway' });
    open(gateways[0]);
    hosts[0].emit({ type: 'publishing', viewerName: 'Laptop' });
    expect(powerStart).toHaveBeenCalledTimes(1);
    expect(app.sentOf('publishing').at(-1)?.sessions).toMatchObject([
      { id: 's1', viewerName: 'Laptop' },
    ]);

    app.say({ sessionId: 's1', type: 'end-session' });
    expect(powerRelease).toHaveBeenCalledTimes(1);
    expect(app.sentOf('publishing').at(-1)?.sessions).toEqual([]);
  });
});

import { EventEmitter } from 'node:events';
import type os from 'node:os';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayClient, networkInterfaceFingerprint } from './client';

class MockWebSocket extends EventEmitter {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = MockWebSocket.OPEN;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = MockWebSocket.CLOSED;
    this.emit('close', 1000, Buffer.from(''));
  });
}

const mockWsInstances: MockWebSocket[] = [];
let mockWsShouldHang = false;

vi.mock('ws', () => {
  const WS = vi.fn().mockImplementation(function () {
    const ws = new MockWebSocket();
    mockWsInstances.push(ws);
    if (mockWsShouldHang) {
      ws.readyState = MockWebSocket.CONNECTING;
    } else {
      setTimeout(() => ws.emit('open'), 0);
    }
    return ws;
  });
  Object.assign(WS, { CLOSED: 3, CLOSING: 2, CONNECTING: 0, OPEN: 1 });
  return { default: WS };
});

const iface = (address: string, internal = false): os.NetworkInterfaceInfo => ({
  address,
  cidr: `${address}/24`,
  family: 'IPv4',
  internal,
  mac: '00:11:22:33:44:55',
  netmask: '255.255.255.0',
});

const authenticate = async (client: GatewayClient) => {
  await vi.advanceTimersByTimeAsync(1);
  (client as any).handleMessage(JSON.stringify({ type: 'auth_success' }));
};

describe('GatewayClient fast sleep/wake & network-change reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockWsInstances.length = 0;
    mockWsShouldHang = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('computes a stable networkInterfaceFingerprint ignoring loopback entries', () => {
    const a = networkInterfaceFingerprint({
      en0: [iface('192.168.1.10')],
      lo0: [iface('127.0.0.1', true)],
      utun0: [iface('10.0.0.2')],
    });
    const b = networkInterfaceFingerprint({
      lo0: [iface('127.0.0.1', true)],
      utun0: [iface('10.0.0.2')],
      en0: [iface('192.168.1.10')],
    });
    const c = networkInterfaceFingerprint({
      en0: [iface('172.20.10.4')],
      lo0: [iface('127.0.0.1', true)],
    });

    expect(a).toBe(b);
    expect(a).not.toContain('127.0.0.1');
    expect(a).not.toBe(c);
  });

  it('detects OS sleep/wake clock jumps and reconnects a dead socket within probeAckTimeoutMs', async () => {
    let clock = 1_000_000;
    const client = new GatewayClient({
      deviceId: 'dev-sleep-dead',
      getNetworkInterfaces: () => ({ en0: [iface('192.168.1.10')] }),
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      probeAckTimeoutMs: 5_000,
      sleepJumpThresholdMs: 10_000,
      token: 'tok',
    });

    client.connect();
    await authenticate(client);
    const firstWs = mockWsInstances[0];
    firstWs.send.mockClear();

    // Simulate the OS sleeping for 60s between monitor ticks.
    clock += 65_000;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(firstWs.send).toHaveBeenCalledWith(JSON.stringify({ type: 'heartbeat' }));
    expect(client.connectionStatus).toBe('connected');

    // No heartbeat_ack arrives within 5s -> forces reconnect immediately.
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(client.connectionStatus).toBe('reconnecting');

    // Reconnects after initial 1s backoff.
    clock += 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mockWsInstances).toHaveLength(2);

    await client.disconnect();
  });

  it('keeps the socket alive after OS wake when heartbeat_ack arrives in time', async () => {
    let clock = 1_000_000;
    const client = new GatewayClient({
      deviceId: 'dev-sleep-alive',
      getNetworkInterfaces: () => ({ en0: [iface('192.168.1.10')] }),
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      probeAckTimeoutMs: 5_000,
      sleepJumpThresholdMs: 10_000,
      token: 'tok',
    });

    client.connect();
    await authenticate(client);
    const firstWs = mockWsInstances[0];
    firstWs.send.mockClear();

    clock += 65_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(firstWs.send).toHaveBeenCalledWith(JSON.stringify({ type: 'heartbeat' }));

    // Gateway answers the probe within 200ms.
    (client as any).handleMessage(JSON.stringify({ type: 'heartbeat_ack' }));
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(client.connectionStatus).toBe('connected');
    expect(mockWsInstances).toHaveLength(1);

    await client.disconnect();
  });

  it('probes on Wi-Fi/interface change and immediately reconnects when dead', async () => {
    let currentIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      en0: [iface('192.168.1.10')],
    };
    let clock = 1_000_000;
    const client = new GatewayClient({
      deviceId: 'dev-wifi-switch',
      getNetworkInterfaces: () => currentIfaces,
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      probeAckTimeoutMs: 5_000,
      token: 'tok',
    });

    client.connect();
    await authenticate(client);
    const firstWs = mockWsInstances[0];
    firstWs.send.mockClear();

    // Switch Wi-Fi subnet without any clock jump.
    currentIfaces = { en0: [iface('172.20.10.4')] };
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(firstWs.send).toHaveBeenCalledWith(JSON.stringify({ type: 'heartbeat' }));

    // No ACK within 5s -> forces reconnect.
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(client.connectionStatus).toBe('reconnecting');

    clock += 1_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(mockWsInstances).toHaveLength(2);

    await client.disconnect();
  });

  it('cancels long exponential backoff immediately when a new network interface appears', async () => {
    let currentIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {};
    let clock = 1_000_000;
    const client = new GatewayClient({
      connectTimeoutMs: 1_000,
      deviceId: 'dev-backoff-wake',
      getNetworkInterfaces: () => currentIfaces,
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      token: 'tok',
    });

    // Fail several connect attempts to grow backoff past 5s (1s -> 2s -> 4s -> 8s).
    mockWsShouldHang = true;
    client.connect();
    for (const step of [1_000, 1_000, 1_000, 2_000, 1_000, 4_000, 1_000]) {
      clock += step;
      await vi.advanceTimersByTimeAsync(step);
    }
    expect(client.connectionStatus).toBe('reconnecting');
    const attemptsBeforeWifi = mockWsInstances.length;

    // Network comes back while sitting in an 8s backoff timer.
    mockWsShouldHang = false;
    currentIfaces = { en0: [iface('192.168.1.42')] };
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);

    expect(mockWsInstances.length).toBeGreaterThan(attemptsBeforeWifi);
    await authenticate(client);
    expect(client.connectionStatus).toBe('connected');

    await client.disconnect();
  });

  it('detects a silent blackhole via periodic heartbeat ACK timeout + confirmation probe', async () => {
    let clock = 1_000_000;
    const client = new GatewayClient({
      deviceId: 'dev-blackhole',
      getNetworkInterfaces: () => ({ en0: [iface('192.168.1.10')] }),
      heartbeatAckTimeoutMs: 10_000,
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      probeAckTimeoutMs: 5_000,
      token: 'tok',
    });

    client.connect();
    await authenticate(client);
    const firstWs = mockWsInstances[0];
    firstWs.send.mockClear();

    // Normal periodic heartbeat at 30s.
    for (let i = 0; i < 6; i += 1) {
      clock += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(firstWs.send).toHaveBeenCalledTimes(1);
    expect(client.connectionStatus).toBe('connected');

    // No ACK after 10s -> sends 1 rapid confirmation probe.
    for (let i = 0; i < 2; i += 1) {
      clock += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(firstWs.send).toHaveBeenCalledTimes(2);
    expect(client.connectionStatus).toBe('connected');

    // No ACK to confirmation probe after 5s -> forces reconnect at 45s (not 120s).
    clock += 5_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(client.connectionStatus).toBe('reconnecting');

    await client.disconnect();
  });

  it('stops monitor and probe timers cleanly on disconnect', async () => {
    let currentIfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      en0: [iface('192.168.1.10')],
    };
    let clock = 1_000_000;
    const client = new GatewayClient({
      deviceId: 'dev-clean-stop',
      getNetworkInterfaces: () => currentIfaces,
      networkMonitorIntervalMs: 5_000,
      now: () => clock,
      token: 'tok',
    });

    client.connect();
    await authenticate(client);
    await client.disconnect();

    currentIfaces = { en0: [iface('10.1.2.3')] };
    clock += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    client.probeOrReconnect('manual after disconnect');

    expect(client.connectionStatus).toBe('disconnected');
    expect(mockWsInstances).toHaveLength(1);
  });
});

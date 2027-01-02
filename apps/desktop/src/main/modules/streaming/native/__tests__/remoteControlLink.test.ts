import { mkdtempSync, rmSync } from 'node:fs';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { connectJson, type JsonLink, listenJson } from '../jsonSocket';
import { type AppToHelper, type HelperToApp, NATIVE_HELPER_PROTOCOL } from '../protocol';
import {
  challengeAnswer,
  challengeProof,
  connectRemoteControl,
  createWindowsRemoteControl,
} from '../remoteControlLink';

const SECRET = '11'.repeat(32);
const PUBLISHER_NONCE = 'e'.repeat(64);

// The publisher end of the pipe, on a unix socket: how it answers the challenge is up to the test.
let dir: string;
let server: net.Server | undefined;
let received: AppToHelper[];
let answer: (link: JsonLink<AppToHelper, HelperToApp>, nonce: string) => void;

const pipe = () => path.join(dir, 'remote-control.sock');
const connect = (secret = SECRET, timeoutMs = 500) =>
  connectRemoteControl(secret, {
    connect: (at) => connectJson<HelperToApp, AppToHelper>(at),
    pipe: pipe(),
    timeoutMs,
  });

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'rc-'));
  received = [];
  answer = (link, nonce) =>
    link.send({
      mac: challengeAnswer(SECRET, nonce),
      nonce: PUBLISHER_NONCE,
      type: 'challenge-response',
    });
  server = await listenJson<AppToHelper, HelperToApp>(pipe(), (link) => {
    link.onMessage((message) => {
      received.push(message);
      if (message.type === 'challenge') answer(link, message.nonce);
    });
  });
});

afterEach(() => {
  server?.close();
  rmSync(dir, { force: true, recursive: true });
});

describe('connectRemoteControl', () => {
  it('matches the publisher: HMAC-SHA256 of the nonce text under the secret, hex', () => {
    // The same vector the C++ publisher's crypto test checks (RFC 4231 case 2's key and data).
    expect(
      challengeAnswer(Buffer.from('Jefe').toString('hex'), 'what do ya want for nothing?'),
    ).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  });

  it('hands over the link once the publisher proves the secret, then proves it in turn', async () => {
    const link = await connect();

    expect(link).toBeDefined();
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[0]).toMatchObject({ type: 'challenge' });
    expect((received[0] as { nonce: string }).nonce).toMatch(/^[\da-f]{64}$/);
    // The publisher takes nothing before this: a program of this user cannot produce it.
    expect(received[1]).toEqual({
      mac: challengeProof(SECRET, PUBLISHER_NONCE),
      type: 'challenge-proof',
    });
    link?.close();
  });

  it('hangs up on a listener that does not know the secret', async () => {
    answer = (link, nonce) =>
      link.send({
        mac: challengeAnswer('22'.repeat(32), nonce),
        nonce: PUBLISHER_NONCE,
        type: 'challenge-response',
      });

    expect(await connect()).toBeUndefined();
    expect(received.map((m) => m.type)).toEqual(['challenge']);
  });

  it('hangs up on a listener that answers with something else', async () => {
    answer = (link) =>
      link.send({ helperVersion: '1', pid: 1, protocol: NATIVE_HELPER_PROTOCOL, type: 'welcome' });

    expect(await connect()).toBeUndefined();
    expect(received.map((m) => m.type)).toEqual(['challenge']);
  });

  it('gives up on a listener that never answers', async () => {
    answer = () => {};

    expect(await connect(SECRET, 100)).toBeUndefined();
  });

  it('finds nobody when nothing listens', async () => {
    server?.close();
    server = undefined;
    rmSync(pipe(), { force: true });

    expect(await connect()).toBeUndefined();
  });

  it('takes a fresh nonce each time', async () => {
    (await connect())?.close();
    (await connect())?.close();
    // Both proofs land too, so none of this test's messages reach the next one.
    await vi.waitFor(() => expect(received).toHaveLength(4));
    const nonces = received
      .filter((m) => m.type === 'challenge')
      .map((m) => (m as { nonce: string }).nonce);

    expect(nonces).toHaveLength(2);
    expect(nonces[0]).not.toBe(nonces[1]);
  });
});

describe('createWindowsRemoteControl', () => {
  const deps = (overrides: Partial<Parameters<typeof createWindowsRemoteControl>[0]> = {}) => ({
    appVersion: '2.4.0',
    authorize: vi.fn(async () => ({ granted: true })),
    connect: (secret: string) =>
      connectRemoteControl(secret, {
        connect: (at) => connectJson<HelperToApp, AppToHelper>(at),
        pipe: pipe(),
        timeoutMs: 500,
      }),
    locale: () => 'zh-CN',
    log: () => {},
    onPeerIdentity: vi.fn(),
    onPublishing: vi.fn(),
    peerIdentities: () => ({}),
    retryDelayMs: 50,
    secret: () => SECRET,
    signStreamIdentity: () => undefined,
    viewers: () => ({}),
    ...overrides,
  });

  it('says hello in the app language after the challenge, and keeps a publisher of another version', async () => {
    let publisher: JsonLink<AppToHelper, HelperToApp> | undefined;
    server?.close();
    rmSync(pipe(), { force: true });
    server = await listenJson<AppToHelper, HelperToApp>(pipe(), (link) => {
      publisher = link;
      link.onMessage((message) => {
        received.push(message);
        if (message.type === 'challenge') answer(link, message.nonce);
        if (message.type === 'hello') {
          link.send({
            helperVersion: '0.0.0.0',
            pid: 1,
            protocol: NATIVE_HELPER_PROTOCOL,
            type: 'welcome',
          });
          link.send({ ready: true, type: 'gateway-status' });
        }
      });
    });
    const remote = createWindowsRemoteControl(deps());
    remote.supervisor.start();

    await vi.waitFor(() => expect(remote.supervisor.isReady).toBe(true));
    expect(received.map((m) => m.type)).toEqual([
      'challenge',
      'challenge-proof',
      'hello',
      'viewers',
      'peer-identities',
    ]);
    expect(received[2]).toMatchObject({ appVersion: '2.4.0', locale: 'zh-CN', type: 'hello' });
    expect(received.some((m) => m.type === 'retire')).toBe(false);
    remote.supervisor.prepareQuit(true);
    publisher?.close();
  });

  it("hands the publisher the sign-in with LobeHub's proxy, and says who is signed in", () => {
    const remote = createWindowsRemoteControl(deps({ proxy: () => 'http://127.0.0.1:7890' }));
    const setGateway = vi.spyOn(remote.supervisor, 'setGateway');
    remote.follow(
      {
        credentials: {
          gatewayUrl: 'wss://gateway.lobehub.com',
          serverUrl: 'https://app.lobehub.com',
          token: 'jwt',
          userId: 'user-1',
        },
        currentDeviceId: 'pc',
        on: () => {},
      },
      () => 'connected',
    );

    expect(setGateway).toHaveBeenCalledWith({
      deviceId: 'pc',
      gatewayUrl: 'wss://gateway.lobehub.com',
      proxy: 'http://127.0.0.1:7890',
      serverUrl: 'https://app.lobehub.com',
      token: 'jwt',
      userId: 'user-1',
    });
    expect(remote.account()).toEqual({
      gatewayUrl: 'wss://gateway.lobehub.com',
      serverUrl: 'https://app.lobehub.com',
      userId: 'user-1',
    });
  });

  it('does not reach for the pipe before remote control was turned on', async () => {
    const connectSpy = vi.fn();
    const remote = createWindowsRemoteControl(
      deps({ connect: connectSpy, secret: () => undefined }),
    );
    remote.supervisor.start();
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(connectSpy).not.toHaveBeenCalled();
    remote.supervisor.prepareQuit(true);
  });
});

import { type ChildProcess, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import {
  sdpFingerprint,
  type StreamIdentity,
  type StreamIdentityFields,
} from '@lobechat/electron-client-ipc/streaming';
import { afterEach, describe, expect, it } from 'vitest';

import { signStreamIdentity, streamPairingCode, verifyStreamIdentity } from '../../identity/crypto';
import type { SignalingChannel, SignalMessage } from '../../transport/signaling';
import { ViewerSession } from '../../transport/viewerSession';
import { loopbackAvailable, loopbackBinary, startLoopback, until } from './swiftLoopback';

// The app's stream device identity (TypeScript) against the Mac helper's (Swift) on the SDPs a real
// Swift publisher and Electron viewer exchange: the same fingerprints, signatures that verify both
// ways, a fingerprint swapped on the way refused by both, the same six digits. The Windows publisher
// checks the same vectors (native/remote-control-win tests/stream_identity_test.cc).

const SESSION = 'c0ffee00-1234-4abc-8def-0123456789ab';
const PUBLISHER = 'mac-studio';
const VIEWER = 'macbook-air';
const PUBLISHER_SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const VIEWER_SEED = Buffer.from(
  '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
  'hex',
);

/** The tool in --identity mode: one answer per request, in order. */
const swiftIdentity = () => {
  const tool: ChildProcess = spawn(loopbackBinary, ['--identity'], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting: ((answer: Record<string, unknown>) => void)[] = [];
  createInterface({ input: tool.stdout! }).on('line', (line) =>
    waiting.shift()?.(JSON.parse(line)),
  );
  const ask = (request: object) =>
    new Promise<Record<string, unknown>>((resolve) => {
      waiting.push(resolve);
      tool.stdin!.write(`${JSON.stringify(request)}\n`);
    });
  return { ask, kill: () => tool.kill() };
};

/** Records the descriptions both ends send. */
const recording = (channel: SignalingChannel, seen: SignalMessage[]): SignalingChannel => ({
  onMessage: (listener) =>
    channel.onMessage((message) => {
      seen.push(message);
      listener(message);
    }),
  send: (message) => {
    seen.push(message);
    channel.send(message);
  },
});

const fieldsFor = (sdp: string, role: 'publisher' | 'viewer'): StreamIdentityFields => ({
  fingerprint: sdpFingerprint(sdp)!,
  ownDeviceId: role === 'publisher' ? PUBLISHER : VIEWER,
  peerDeviceId: role === 'publisher' ? VIEWER : PUBLISHER,
  role,
  sessionId: SESSION,
});

let publisher: ReturnType<typeof startLoopback> | undefined;
let identity: ReturnType<typeof swiftIdentity> | undefined;
let viewer: ViewerSession | undefined;
afterEach(() => {
  viewer?.close();
  publisher?.kill();
  identity?.kill();
});

describe.skipIf(!loopbackAvailable)('stream device identity, app ↔ Mac helper', () => {
  it('agrees on real SDPs, verifies both ways and refuses a fingerprint swapped on the way', async () => {
    publisher = startLoopback();
    identity = swiftIdentity();
    const seen: SignalMessage[] = [];
    let controlOpen = false;
    viewer = new ViewerSession({
      iceServers: [],
      onAccessUnit: () => {},
      onControl: () => {},
      onControlOpen: () => {
        controlOpen = true;
      },
      signaling: recording(publisher.signaling, seen),
    });
    // Connected: DTLS ran with the fingerprints these SDPs announce.
    await until(() => controlOpen);
    const descriptions = seen.filter((message) => message.kind === 'description');
    const offer = descriptions.find((message) => message.type === 'offer')!.sdp;
    const answer = descriptions.find((message) => message.type === 'answer')!.sdp;

    for (const sdp of [offer, answer]) {
      expect(sdpFingerprint(sdp)).toMatch(/^sha-256 [\dA-F]{2}(:[\dA-F]{2}){31}$/);
      expect((await identity.ask({ op: 'fingerprint', sdp })).fingerprint).toBe(
        sdpFingerprint(sdp),
      );
    }
    expect(sdpFingerprint(offer)).not.toBe(sdpFingerprint(answer));

    // The Mac signs its offer; the app, viewing, verifies it.
    const publisherSigned = (
      await identity.ask({
        ...fieldsFor(offer, 'publisher'),
        op: 'sign',
        sdp: offer,
        seed: PUBLISHER_SEED,
      })
    ).identity as StreamIdentity;
    expect(verifyStreamIdentity(fieldsFor(offer, 'publisher'), publisherSigned)).toBe(true);

    // The app signs its answer; the Mac verifies it.
    const viewerSigned = signStreamIdentity(fieldsFor(answer, 'viewer'), VIEWER_SEED);
    const check = (sdp: string, signed: StreamIdentity, role: 'publisher' | 'viewer') =>
      identity!.ask({ ...fieldsFor(answer, role), identity: signed, op: 'verify', sdp });
    expect((await check(answer, viewerSigned, 'viewer')).valid).toBe(true);

    // Someone in the middle puts their own DTLS fingerprint in the signed offer: refused by both.
    const swap = (sdp: string, fingerprint: string) =>
      sdp.replaceAll(/a=fingerprint:\S+ \S+/g, `a=fingerprint:${fingerprint.toLowerCase()}`);
    const tampered = swap(offer, sdpFingerprint(answer)!);
    expect(sdpFingerprint(tampered)).toBe(sdpFingerprint(answer));
    expect(verifyStreamIdentity(fieldsFor(tampered, 'publisher'), publisherSigned)).toBe(false);
    expect(
      (
        await identity.ask({
          ...fieldsFor(tampered, 'publisher'),
          identity: publisherSigned,
          op: 'verify',
          sdp: tampered,
        })
      ).valid,
    ).toBe(false);
    // And a signature made for the other role does not pass as this one.
    expect((await check(answer, publisherSigned, 'viewer')).valid).toBe(false);

    const code = streamPairingCode({
      publisherKey: publisherSigned.publicKey,
      sessionId: SESSION,
      viewerKey: viewerSigned.publicKey,
    });
    expect(code).toMatch(/^\d{6}$/);
    expect(
      (
        await identity.ask({
          op: 'pairing',
          publisherKey: publisherSigned.publicKey,
          sessionId: SESSION,
          viewerKey: viewerSigned.publicKey,
        })
      ).code,
    ).toBe(code);
  }, 30_000);
});

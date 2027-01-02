import { describe, expect, it } from 'vitest';

import { PeerIdentities, type PeerIdentityRecord } from '../peerIdentities';

const memory = () => {
  let value: Record<string, PeerIdentityRecord> = {};
  return { read: () => value, write: (next: Record<string, PeerIdentityRecord>) => (value = next) };
};

const KEY_A = 'A'.repeat(43);
const KEY_B = 'B'.repeat(43);

describe('PeerIdentities.check', () => {
  it('sees a signed device for the first time as new, an unsigned one as unsigned', () => {
    const peers = new PeerIdentities(memory());
    expect(peers.check('d1', KEY_A)).toEqual({ status: 'new' });
    expect(peers.check('d1', undefined)).toEqual({ status: 'unsigned' });
  });

  it('matches the pinned key, and calls another key changed', () => {
    const peers = new PeerIdentities(memory());
    peers.pin('d1', KEY_A, 1000);
    expect(peers.check('d1', KEY_A)).toMatchObject({ status: 'match' });
    expect(peers.check('d1', KEY_B)).toMatchObject({ status: 'changed' });
  });

  it('calls a pinned device that stopped signing a downgrade', () => {
    const peers = new PeerIdentities(memory());
    peers.pin('d1', KEY_A, 1000);
    expect(peers.check('d1', undefined)).toMatchObject({ status: 'downgrade' });
  });

  it('keeps devices apart', () => {
    const peers = new PeerIdentities(memory());
    peers.pin('d1', KEY_A, 1000);
    expect(peers.check('d2', KEY_A)).toEqual({ status: 'new' });
  });

  it('does not take a device id that is an Object.prototype key for a pinned one', () => {
    const peers = new PeerIdentities(memory());
    expect(peers.check('constructor', KEY_A)).toEqual({ status: 'new' });
  });
});

describe('PeerIdentities records', () => {
  it('pins as first seen, and upgrades to code only for the pinned key', () => {
    const peers = new PeerIdentities(memory());
    expect(peers.pin('d1', KEY_A, 1000)).toEqual({
      pinnedAt: 1000,
      publicKey: KEY_A,
      verified: 'tofu',
    });
    expect(peers.upgrade('d1', KEY_B)).toBe(false);
    expect(peers.get('d1')?.verified).toBe('tofu');
    expect(peers.upgrade('d1', KEY_A)).toBe(true);
    expect(peers.get('d1')?.verified).toBe('code');
  });

  it('remembers Simulators for the pinned key only, and forgets them with a new key', () => {
    const peers = new PeerIdentities(memory());
    peers.pin('d1', KEY_A, 1000);
    expect(peers.allowSimulators('d1', KEY_B)).toBe(false);
    expect(peers.allowSimulators('d1', KEY_A)).toBe(true);
    expect(peers.get('d1')?.simulatorAllowed).toBe(true);
    peers.pin('d1', KEY_B, 2000, 'code');
    expect(peers.get('d1')).toEqual({ pinnedAt: 2000, publicKey: KEY_B, verified: 'code' });
  });

  it('forgets a device', () => {
    const peers = new PeerIdentities(memory());
    peers.pin('d1', KEY_A, 1000);
    expect(peers.forget('d1')).toBe(true);
    expect(peers.check('d1', KEY_A)).toEqual({ status: 'new' });
  });
});

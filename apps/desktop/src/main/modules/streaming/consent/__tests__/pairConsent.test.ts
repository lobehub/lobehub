import { describe, expect, it, vi } from 'vitest';

import { PeerIdentities, type PeerIdentityRecord } from '../../identity/peerIdentities';
import type { ConsentChoice, ConsentPrompt } from '../desktopConsent';
import { createPairAuthorizer } from '../pairConsent';
import { type UnattendedViewer, UnattendedViewers } from '../unattendedViewers';

const KEY = 'A'.repeat(43);
const OTHER_KEY = 'B'.repeat(43);

const setup = (choice: ConsentChoice) => {
  let pinned: Record<string, PeerIdentityRecord> = {};
  let allowed: Record<string, UnattendedViewer> = {};
  const peers = new PeerIdentities({ read: () => pinned, write: (value) => (pinned = value) });
  const viewers = new UnattendedViewers({
    read: () => allowed,
    write: (value) => (allowed = value),
  });
  const ask = vi.fn(
    async (_prompt: ConsentPrompt, _ended: AbortSignal | undefined, _viewer: string) => choice,
  );
  return { ask, authorize: createPairAuthorizer({ ask, peers, viewers }), peers, viewers };
};

describe('createPairAuthorizer', () => {
  it('asks with the digits, then trusts the key as compared and allows the viewer from now on', async () => {
    const { ask, authorize, peers, viewers } = setup('allow');
    const onCode = vi.fn();
    const result = await authorize(
      'laptop',
      'Air',
      { pairingCode: '123456', peerKey: KEY, status: 'verified' },
      onCode,
    );
    expect(ask).toHaveBeenCalledWith(
      {
        code: '123456',
        kind: 'ask',
        offerAlways: false,
        scope: 'pair',
        unverified: false,
        viewerName: 'Air',
      },
      undefined,
      'laptop',
    );
    expect(onCode).toHaveBeenCalledOnce();
    expect(result.granted).toBe(true);
    expect(peers.get('laptop')).toMatchObject({ publicKey: KEY, verified: 'code' });
    expect(viewers.verify('laptop', result.credential, KEY)).toBe(true);
  });

  it('pairs a device whose key changed once the digits were compared, keeping its new key', async () => {
    const { ask, authorize, peers, viewers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    const result = await authorize('laptop', 'Air', {
      pairingCode: '654321',
      peerKey: OTHER_KEY,
      status: 'changed',
    });
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'changed', scope: 'pair' }),
      undefined,
      'laptop',
    );
    expect(peers.get('laptop')).toMatchObject({ publicKey: OTHER_KEY, verified: 'code' });
    expect(viewers.verify('laptop', result.credential, OTHER_KEY)).toBe(true);
  });

  it('keeps nothing when the person refuses, or the session ends first', async () => {
    const refused = setup('deny');
    await expect(
      refused.authorize('laptop', 'Air', {
        pairingCode: '123456',
        peerKey: KEY,
        status: 'verified',
      }),
    ).resolves.toEqual({ granted: false });
    expect(refused.peers.get('laptop')).toBeUndefined();
    expect(refused.viewers.list()).toEqual([]);

    const gone = setup('allow');
    const ended = new AbortController();
    gone.ask.mockImplementation(async () => {
      ended.abort();
      return 'allow';
    });
    await expect(
      gone.authorize(
        'laptop',
        'Air',
        { pairingCode: '123456', peerKey: KEY, status: 'verified' },
        undefined,
        ended.signal,
      ),
    ).resolves.toEqual({ granted: false });
    expect(gone.viewers.list()).toEqual([]);
  });

  it('refuses without asking a viewer that did not sign, or has no digits to compare', async () => {
    const { ask, authorize, viewers } = setup('allow');
    await expect(authorize('old', 'Old Mac', { status: 'unsigned' })).resolves.toEqual({
      granted: false,
    });
    await expect(authorize('laptop', 'Air', { peerKey: KEY, status: 'verified' })).resolves.toEqual(
      { granted: false },
    );
    expect(ask).not.toHaveBeenCalled();
    expect(viewers.list()).toEqual([]);
  });
});

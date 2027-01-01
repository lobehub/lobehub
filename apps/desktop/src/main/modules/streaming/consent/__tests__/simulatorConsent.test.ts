import { describe, expect, it, vi } from 'vitest';

import { PeerIdentities, type PeerIdentityRecord } from '../../identity/peerIdentities';
import type { ConsentChoice } from '../desktopConsent';
import { createSimulatorAuthorizer } from '../simulatorConsent';

const KEY = 'A'.repeat(43);
const OTHER_KEY = 'B'.repeat(43);

const setup = (choice: ConsentChoice) => {
  let pinned: Record<string, PeerIdentityRecord> = {};
  const peers = new PeerIdentities({ read: () => pinned, write: (value) => (pinned = value) });
  const ask = vi.fn(async (_prompt: { offerAlways: boolean; viewerName: string }) => choice);
  return { ask, authorize: createSimulatorAuthorizer({ ask, peers }), peers };
};

describe('createSimulatorAuthorizer', () => {
  it('asks a viewer the first time, and remembers "always allow" on its pinned key', async () => {
    const { ask, authorize, peers } = setup('always');
    peers.pin('laptop', KEY, 1);
    await expect(authorize('laptop', 'Air', { peerKey: KEY, status: 'verified' })).resolves.toEqual(
      { granted: true },
    );
    expect(ask).toHaveBeenCalledWith({ offerAlways: true, viewerName: 'Air' }, undefined);
    expect(peers.get('laptop')?.simulatorAllowed).toBe(true);

    await expect(authorize('laptop', 'Air', { peerKey: KEY, status: 'verified' })).resolves.toEqual(
      { granted: true },
    );
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks again when the viewer signs with another key than the one allowed', async () => {
    const { ask, authorize, peers } = setup('deny');
    peers.pin('laptop', KEY, 1);
    peers.allowSimulators('laptop', KEY);
    await expect(
      authorize('laptop', 'Air', { peerKey: OTHER_KEY, status: 'changed' }),
    ).resolves.toEqual({ granted: false });
    expect(ask).toHaveBeenCalledWith({ offerAlways: false, viewerName: 'Air' }, undefined);
  });

  it('asks a viewer that did not sign every time, and never remembers it', async () => {
    const { ask, authorize, peers } = setup('always');
    await expect(authorize('old-mac', 'Old Mac', { status: 'unsigned' })).resolves.toEqual({
      granted: true,
    });
    expect(ask).toHaveBeenCalledWith({ offerAlways: false, viewerName: 'Old Mac' }, undefined);
    expect(peers.get('old-mac')).toBeUndefined();
    await authorize('old-mac', 'Old Mac', { status: 'unsigned' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('lets "allow" through once without remembering it', async () => {
    const { authorize, peers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    await expect(authorize('laptop', 'Air', { peerKey: KEY, status: 'verified' })).resolves.toEqual(
      { granted: true },
    );
    expect(peers.get('laptop')?.simulatorAllowed).toBeUndefined();
  });

  it('remembers a viewer met for the first time once allowed, and nothing when its session ended', async () => {
    const { authorize, peers } = setup('always');
    await authorize('laptop', 'Air', { peerKey: KEY, status: 'verified' });
    expect(peers.get('laptop')).toMatchObject({ publicKey: KEY, simulatorAllowed: true });

    const ended = setup('always');
    const controller = new AbortController();
    const asking = ended.authorize(
      'laptop',
      'Air',
      { peerKey: KEY, status: 'verified' },
      controller.signal,
    );
    controller.abort();
    await expect(asking).resolves.toEqual({ granted: false });
    expect(ended.peers.get('laptop')).toBeUndefined();
  });
});

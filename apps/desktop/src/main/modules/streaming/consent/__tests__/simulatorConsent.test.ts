import { describe, expect, it, vi } from 'vitest';

import { PeerIdentities, type PeerIdentityRecord } from '../../identity/peerIdentities';
import type { ConsentChoice, ConsentPrompt } from '../desktopConsent';
import { createSimulatorAuthorizer } from '../simulatorConsent';

const KEY = 'A'.repeat(43);
const OTHER_KEY = 'B'.repeat(43);

const setup = (choice: ConsentChoice, trustAccountDevices = false) => {
  let pinned: Record<string, PeerIdentityRecord> = {};
  const peers = new PeerIdentities({ read: () => pinned, write: (value) => (pinned = value) });
  const ask = vi.fn(async (_prompt: ConsentPrompt) => choice);
  return {
    ask,
    authorize: createSimulatorAuthorizer({
      ask,
      peers,
      trustAccountDevices: () => trustAccountDevices,
    }),
    peers,
  };
};

describe('createSimulatorAuthorizer', () => {
  it('asks a viewer the first time, and remembers "always allow" on its pinned key', async () => {
    const { ask, authorize, peers } = setup('always');
    peers.pin('laptop', KEY, 1);
    const onCode = vi.fn();
    await expect(
      authorize(
        'laptop',
        'Air',
        { pairingCode: '123456', peerKey: KEY, status: 'verified' },
        onCode,
      ),
    ).resolves.toEqual({ granted: true });
    expect(ask).toHaveBeenCalledWith(
      {
        code: '123456',
        kind: 'ask',
        offerAlways: true,
        scope: 'simulator',
        unverified: false,
        viewerName: 'Air',
      },
      undefined,
    );
    expect(onCode).toHaveBeenCalledOnce();
    expect(peers.get('laptop')?.simulatorAllowed).toBe(true);

    await expect(
      authorize('laptop', 'Air', { pairingCode: '123456', peerKey: KEY, status: 'verified' }),
    ).resolves.toEqual({ granted: true });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('warns that a viewer changed its key and shows the digits, keeping the old key when turned down', async () => {
    const { ask, authorize, peers } = setup('deny');
    peers.pin('laptop', KEY, 1);
    peers.allowSimulators('laptop', KEY);
    const onCode = vi.fn();
    await expect(
      authorize(
        'laptop',
        'Air',
        { pairingCode: '654321', peerKey: OTHER_KEY, status: 'changed' },
        onCode,
      ),
    ).resolves.toEqual({ granted: false });
    expect(ask).toHaveBeenCalledWith(
      {
        code: '654321',
        kind: 'changed',
        offerAlways: true,
        scope: 'simulator',
        unverified: false,
        viewerName: 'Air',
      },
      undefined,
    );
    expect(onCode).toHaveBeenCalledOnce();
    expect(peers.get('laptop')).toMatchObject({ publicKey: KEY, simulatorAllowed: true });
  });

  it('trusts a changed key once the digits on both screens matched', async () => {
    const { authorize, peers } = setup('always');
    peers.pin('laptop', KEY, 1);
    await expect(
      authorize('laptop', 'Air', { pairingCode: '654321', peerKey: OTHER_KEY, status: 'changed' }),
    ).resolves.toEqual({ granted: true });
    expect(peers.get('laptop')).toMatchObject({
      publicKey: OTHER_KEY,
      simulatorAllowed: true,
      verified: 'code',
    });
  });

  it('says there are no digits when a changed viewer did not sign this time, and remembers nothing', async () => {
    const { ask, authorize, peers } = setup('always');
    peers.pin('laptop', KEY, 1);
    await authorize('laptop', 'Air', { status: 'changed' });
    expect(ask).toHaveBeenCalledWith(
      {
        kind: 'changed',
        offerAlways: false,
        scope: 'simulator',
        unverified: true,
        viewerName: 'Air',
      },
      undefined,
    );
    expect(peers.get('laptop')).toMatchObject({ publicKey: KEY });
    expect(peers.get('laptop')?.simulatorAllowed).toBeUndefined();
  });

  it('asks a viewer that did not sign every time, and never remembers it', async () => {
    const { ask, authorize, peers } = setup('always');
    await expect(authorize('old-mac', 'Old Mac', { status: 'unsigned' })).resolves.toEqual({
      granted: true,
    });
    expect(ask).toHaveBeenCalledWith(
      {
        kind: 'ask',
        offerAlways: false,
        scope: 'simulator',
        unverified: true,
        viewerName: 'Old Mac',
      },
      undefined,
    );
    expect(peers.get('old-mac')).toBeUndefined();
    await authorize('old-mac', 'Old Mac', { status: 'unsigned' });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('lets "allow" through once without remembering it', async () => {
    const { authorize, peers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    await expect(
      authorize('laptop', 'Air', { pairingCode: '123456', peerKey: KEY, status: 'verified' }),
    ).resolves.toEqual({ granted: true });
    expect(peers.get('laptop')?.simulatorAllowed).toBeUndefined();
  });

  it('remembers a viewer met for the first time once allowed, and nothing when its session ended', async () => {
    const { authorize, peers } = setup('always');
    await authorize('laptop', 'Air', { pairingCode: '123456', peerKey: KEY, status: 'verified' });
    expect(peers.get('laptop')).toMatchObject({
      publicKey: KEY,
      simulatorAllowed: true,
      verified: 'code',
    });

    const ended = setup('always');
    const controller = new AbortController();
    const asking = ended.authorize(
      'laptop',
      'Air',
      { pairingCode: '123456', peerKey: KEY, status: 'verified' },
      undefined,
      controller.signal,
    );
    controller.abort();
    await expect(asking).resolves.toEqual({ granted: false });
    expect(ended.peers.get('laptop')).toBeUndefined();
  });

  describe("trusting the account's devices", () => {
    it('lets a viewer that signs with the key kept for it in without asking', async () => {
      const { ask, authorize, peers } = setup('deny', true);
      peers.pin('laptop', KEY, 1);
      await expect(
        authorize('laptop', 'Air', { pairingCode: '123456', peerKey: KEY, status: 'verified' }),
      ).resolves.toEqual({ granted: true });
      expect(ask).not.toHaveBeenCalled();
    });

    it('lets a viewer met for the first time in without asking, and keeps its key', async () => {
      const { ask, authorize, peers } = setup('deny', true);
      await expect(
        authorize('laptop', 'Air', { pairingCode: '123456', peerKey: KEY, status: 'verified' }),
      ).resolves.toEqual({ granted: true });
      expect(ask).not.toHaveBeenCalled();
      expect(peers.get('laptop')).toMatchObject({ publicKey: KEY, verified: 'tofu' });
    });

    it('still asks, with the digits, a viewer whose key changed, and one that did not sign', async () => {
      const changed = setup('deny', true);
      changed.peers.pin('laptop', KEY, 1);
      await expect(
        changed.authorize('laptop', 'Air', {
          pairingCode: '654321',
          peerKey: OTHER_KEY,
          status: 'changed',
        }),
      ).resolves.toEqual({ granted: false });
      expect(changed.ask).toHaveBeenCalledWith(
        expect.objectContaining({ code: '654321', kind: 'changed' }),
        undefined,
      );

      const unsigned = setup('deny', true);
      await unsigned.authorize('old-mac', 'Old Mac', { status: 'unsigned' });
      expect(unsigned.ask).toHaveBeenCalledOnce();
    });
  });
});

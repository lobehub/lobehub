import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PeerIdentities, type PeerIdentityRecord } from '../../identity/peerIdentities';
import {
  askDesktopConsent,
  CONSENT_BUTTONS,
  CONSENT_TIMEOUT_MS,
  createDesktopAuthorizer,
} from '../desktopConsent';
import { type ConsentPrompt } from '../desktopConsent';
import { type UnattendedViewer, UnattendedViewers } from '../unattendedViewers';

/** A dialog that stays open until clicked or closed by its signal (resolving as cancelled). */
const fakeDialog = () => {
  let click: ((index: number) => void) | undefined;
  const show = vi.fn(
    (signal: AbortSignal) =>
      new Promise<number>((resolve) => {
        click = resolve;
        signal.addEventListener('abort', () => resolve(CONSENT_BUTTONS.indexOf('deny')));
      }),
  );
  return { click: (choice: string) => click?.(CONSENT_BUTTONS.indexOf(choice as never)), show };
};

describe('askDesktopConsent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('returns the clicked choice', async () => {
    for (const choice of ['allow', 'always', 'deny'] as const) {
      const dialog = fakeDialog();
      const asking = askDesktopConsent(dialog.show);
      dialog.click(choice);
      await expect(asking).resolves.toBe(choice);
    }
  });

  it('refuses and closes the dialog after 30 seconds without an answer', async () => {
    const dialog = fakeDialog();
    const asking = askDesktopConsent(dialog.show);
    await vi.advanceTimersByTimeAsync(CONSENT_TIMEOUT_MS - 1);
    expect(dialog.show.mock.calls[0][0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(asking).resolves.toBe('deny');
    expect(dialog.show.mock.calls[0][0].aborted).toBe(true);
  });

  it('reads the clicked button from the choices the dialog showed', async () => {
    const asking = askDesktopConsent(async () => 1, ['deny', 'allow']);
    await expect(asking).resolves.toBe('allow');
    await expect(askDesktopConsent(async () => 2, ['deny', 'allow'])).resolves.toBe('deny');
  });

  it('closes the dialog and refuses when the session it asks for ends', async () => {
    const dialog = fakeDialog();
    const ended = new AbortController();
    const asking = askDesktopConsent(
      dialog.show,
      CONSENT_BUTTONS,
      CONSENT_TIMEOUT_MS,
      ended.signal,
    );
    ended.abort();
    await expect(asking).resolves.toBe('deny');
    expect(dialog.show.mock.calls[0][0].aborted).toBe(true);
  });

  it('refuses when the dialog fails to open', async () => {
    await expect(askDesktopConsent(() => Promise.reject(new Error('no display')))).resolves.toBe(
      'deny',
    );
  });
});

describe('createDesktopAuthorizer', () => {
  const KEY = 'A'.repeat(43);
  const OTHER_KEY = 'B'.repeat(43);
  const verified = { pairingCode: '123456', peerKey: KEY, status: 'verified' as const };

  const setup = (choice: 'allow' | 'always' | 'deny', codesMatch = true) => {
    let stored: Record<string, UnattendedViewer> = {};
    const viewers = new UnattendedViewers({
      read: () => stored,
      write: (value) => (stored = value),
    });
    let pinned: Record<string, PeerIdentityRecord> = {};
    const peers = new PeerIdentities({ read: () => pinned, write: (value) => (pinned = value) });
    const ask = vi.fn(async (_prompt: ConsentPrompt) => choice);
    const confirmCode = vi.fn(async () => codesMatch);
    const onCode = vi.fn();
    const authorize = createDesktopAuthorizer({ ask, confirmCode, peers, viewers });
    return { ask, authorize, confirmCode, onCode, peers, viewers };
  };

  it('asks a verified viewer, offering "always allow"', async () => {
    const once = setup('allow');
    await expect(once.authorize('laptop', 'MacBook Air', undefined, verified)).resolves.toEqual({
      granted: true,
    });
    expect(once.viewers.list()).toEqual([]);
    expect(once.ask).toHaveBeenCalledWith(
      {
        kind: 'ask',
        offerAlways: true,
        unverified: false,
        viewerName: 'MacBook Air',
      },
      undefined,
    );

    const denied = setup('deny');
    await expect(denied.authorize('laptop', 'MacBook Air', undefined, verified)).resolves.toEqual({
      granted: false,
    });
  });

  it('issues a credential for "always allow" only after both screens showed the same digits', async () => {
    const always = setup('always');
    always.peers.pin('laptop', KEY, 1);
    const result = await always.authorize(
      'laptop',
      'MacBook Air',
      undefined,
      verified,
      always.onCode,
    );
    expect(always.onCode).toHaveBeenCalledOnce();
    expect(always.confirmCode).toHaveBeenCalledWith('MacBook Air', '123456', undefined);
    expect(result.granted).toBe(true);
    expect(always.viewers.verify('laptop', result.credential, KEY)).toBe(true);
    expect(always.peers.get('laptop')?.verified).toBe('code');

    const mismatch = setup('always', false);
    await expect(mismatch.authorize('laptop', 'MacBook Air', undefined, verified)).resolves.toEqual(
      { granted: false },
    );
    expect(mismatch.viewers.list()).toEqual([]);
  });

  it('lets an allowed viewer in without asking only when it signed with the key it was allowed with', async () => {
    const { ask, authorize, viewers } = setup('deny');
    const credential = viewers.issue('laptop', 'MacBook Air', KEY);
    await expect(authorize('laptop', 'MacBook Air', credential, verified)).resolves.toEqual({
      granted: true,
    });
    expect(ask).not.toHaveBeenCalled();

    // Same credential without a signature, or signed with another key: asked, and here refused.
    await expect(
      authorize('laptop', 'MacBook Air', credential, { status: 'unsigned' }),
    ).resolves.toEqual({ granted: false });
    await expect(
      authorize('laptop', 'MacBook Air', credential, { peerKey: OTHER_KEY, status: 'changed' }),
    ).resolves.toEqual({ granted: false });
    await expect(authorize('impostor', 'MacBook Air', credential, verified)).resolves.toEqual({
      granted: false,
    });
    expect(ask).toHaveBeenCalledTimes(3);
  });

  it('never offers "always allow" to a viewer that did not sign, and issues nothing', async () => {
    const { ask, authorize, viewers } = setup('always');
    const result = await authorize('old-mac', 'Old Mac', undefined, { status: 'unsigned' });
    expect(ask).toHaveBeenCalledWith(
      {
        kind: 'ask',
        offerAlways: false,
        unverified: true,
        viewerName: 'Old Mac',
      },
      undefined,
    );
    expect(result).toEqual({ granted: true });
    expect(viewers.list()).toEqual([]);
  });

  it('shows the digits with the warning when a viewer key changed, and trusts the new key once allowed', async () => {
    const { ask, authorize, confirmCode, onCode, peers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    const result = await authorize(
      'laptop',
      'MacBook Air',
      undefined,
      { pairingCode: '654321', peerKey: OTHER_KEY, status: 'changed' },
      onCode,
    );
    expect(ask).toHaveBeenCalledWith(
      {
        code: '654321',
        kind: 'changed',
        offerAlways: true,
        unverified: false,
        viewerName: 'MacBook Air',
      },
      undefined,
    );
    expect(onCode).toHaveBeenCalledOnce();
    expect(confirmCode).not.toHaveBeenCalled();
    expect(result).toEqual({ granted: true });
    expect(peers.get('laptop')).toMatchObject({ publicKey: OTHER_KEY, verified: 'code' });
  });

  it('keeps the old key when a changed viewer is turned down', async () => {
    const { authorize, peers } = setup('deny');
    peers.pin('laptop', KEY, 1);
    await authorize('laptop', 'MacBook Air', undefined, {
      pairingCode: '654321',
      peerKey: OTHER_KEY,
      status: 'changed',
    });
    expect(peers.get('laptop')?.publicKey).toBe(KEY);
  });

  it('asks, with the digits, a viewer that wants to compare them, even with a valid credential', async () => {
    const { ask, authorize, onCode, peers, viewers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    const credential = viewers.issue('laptop', 'MacBook Air', KEY);
    const result = await authorize(
      'laptop',
      'MacBook Air',
      credential,
      { ...verified, confirmCode: true },
      onCode,
    );
    expect(ask).toHaveBeenCalledWith(
      {
        code: '123456',
        kind: 'confirm',
        offerAlways: true,
        unverified: false,
        viewerName: 'MacBook Air',
      },
      undefined,
    );
    expect(onCode).toHaveBeenCalledOnce();
    expect(result).toEqual({ granted: true });
    expect(peers.get('laptop')?.verified).toBe('code');
  });

  it('remembers a viewer met for the first time only once the person here allows it', async () => {
    const denied = setup('deny');
    await denied.authorize('laptop', 'MacBook Air', undefined, verified);
    expect(denied.peers.get('laptop')).toBeUndefined();

    const allowed = setup('allow');
    await expect(allowed.authorize('laptop', 'MacBook Air', undefined, verified)).resolves.toEqual({
      granted: true,
    });
    expect(allowed.peers.get('laptop')).toMatchObject({ publicKey: KEY, verified: 'tofu' });

    // "Always allow" with matching digits: pinned as compared, and the credential works.
    const always = setup('always');
    const result = await always.authorize('laptop', 'MacBook Air', undefined, verified);
    expect(always.peers.get('laptop')).toMatchObject({ publicKey: KEY, verified: 'code' });
    expect(always.viewers.verify('laptop', result.credential, KEY)).toBe(true);
  });

  it('trusts nothing when the session ended while the person here was deciding', async () => {
    for (const identity of [
      verified,
      { pairingCode: '654321', peerKey: OTHER_KEY, status: 'changed' as const },
      { ...verified, confirmCode: true },
    ]) {
      const { authorize, peers, viewers } = setup('always');
      peers.pin('laptop', KEY, 1);
      const ended = new AbortController();
      const asking = authorize(
        'laptop',
        'MacBook Air',
        undefined,
        identity,
        undefined,
        ended.signal,
      );
      ended.abort();
      await expect(asking).resolves.toEqual({ granted: false });
      expect(peers.get('laptop')).toMatchObject({ publicKey: KEY, verified: 'tofu' });
      expect(viewers.list()).toEqual([]);
    }
  });

  it('says there are no digits to compare when a changed viewer did not sign this time', async () => {
    const { ask, authorize, onCode, peers } = setup('allow');
    peers.pin('laptop', KEY, 1);
    await expect(
      authorize('laptop', 'MacBook Air', undefined, { status: 'changed' }, onCode),
    ).resolves.toEqual({ granted: true });
    expect(ask).toHaveBeenCalledWith(
      {
        kind: 'changed',
        offerAlways: false,
        unverified: true,
        viewerName: 'MacBook Air',
      },
      undefined,
    );
    expect(onCode).not.toHaveBeenCalled();
    expect(peers.get('laptop')?.publicKey).toBe(KEY);
  });
});

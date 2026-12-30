import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  askDesktopConsent,
  CONSENT_BUTTONS,
  CONSENT_TIMEOUT_MS,
  createDesktopAuthorizer,
} from '../desktopConsent';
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

  it('refuses when the dialog fails to open', async () => {
    await expect(askDesktopConsent(() => Promise.reject(new Error('no display')))).resolves.toBe(
      'deny',
    );
  });
});

describe('createDesktopAuthorizer', () => {
  const setup = (choice: 'allow' | 'always' | 'deny') => {
    let stored: Record<string, UnattendedViewer> = {};
    const viewers = new UnattendedViewers({
      read: () => stored,
      write: (value) => (stored = value),
    });
    const ask = vi.fn(async () => choice);
    return { ask, authorize: createDesktopAuthorizer({ ask, viewers }), viewers };
  };

  it('asks, and issues a credential only for "always allow"', async () => {
    const once = setup('allow');
    await expect(once.authorize('laptop', 'MacBook Air', undefined)).resolves.toEqual({
      granted: true,
    });
    expect(once.viewers.list()).toEqual([]);
    expect(once.ask).toHaveBeenCalledWith('MacBook Air');

    const denied = setup('deny');
    await expect(denied.authorize('laptop', 'MacBook Air', undefined)).resolves.toEqual({
      granted: false,
    });

    const always = setup('always');
    const result = await always.authorize('laptop', 'MacBook Air', undefined);
    expect(result.granted).toBe(true);
    expect(always.viewers.verify('laptop', result.credential)).toBe(true);
  });

  it('skips the question for an allowed viewer presenting its credential, and only then', async () => {
    const { ask, authorize, viewers } = setup('deny');
    const credential = viewers.issue('laptop', 'MacBook Air');
    await expect(authorize('laptop', 'MacBook Air', credential)).resolves.toEqual({
      granted: true,
    });
    expect(ask).not.toHaveBeenCalled();

    // Same device id without the credential, or another device with it: asked, and here refused.
    await expect(authorize('laptop', 'MacBook Air', undefined)).resolves.toEqual({
      granted: false,
    });
    await expect(authorize('impostor', 'MacBook Air', credential)).resolves.toEqual({
      granted: false,
    });
    expect(ask).toHaveBeenCalledTimes(2);
  });
});

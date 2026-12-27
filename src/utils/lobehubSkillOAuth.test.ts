/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { waitForSkillAccount } from './lobehubSkillOAuth';

const openPopup = () => {
  const popup = { close: vi.fn(), closed: false, location: { href: 'about:blank' } };
  return popup as typeof popup & Window;
};
const settled = (promise: Promise<unknown>) => {
  const result: { error?: any; value?: unknown } = {};
  promise.then(
    (value) => (result.value = value),
    (error) => (result.error = error),
  );
  return result;
};

const hasFocus = vi.spyOn(document, 'hasFocus');
beforeEach(() => {
  vi.useFakeTimers();
  hasFocus.mockReturnValue(false);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('waitForSkillAccount', () => {
  it('asks at once when the window reports it is done', async () => {
    const popup = openPopup();
    const check = vi.fn().mockResolvedValue('a');
    const result = settled(waitForSkillAccount(popup, 'https://market', check));
    expect(popup.location.href).toBe('https://market');

    const message = (source: unknown, origin = window.location.origin) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'LOBEHUB_SKILL_ACCOUNT_AUTH_SUCCESS' },
          origin,
          source: source as Window,
        }),
      );
    message(popup, 'https://evil.example');
    message(window);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).not.toHaveBeenCalled();

    message(popup);
    await vi.advanceTimersByTimeAsync(0);
    expect(result.value).toBe('a');
    expect(popup.close).toHaveBeenCalled();
  });

  it('keeps waiting for a window that only reads as closed', async () => {
    const popup = openPopup();
    let done = false;
    const result = settled(
      waitForSkillAccount(popup, 'https://market', async () => (done ? 'a' : undefined)),
    );
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result).toEqual({});
    done = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(result.value).toBe('a');
  });

  it('gives up once the window is closed and the user is back', async () => {
    const popup = openPopup();
    const result = settled(waitForSkillAccount(popup, 'https://market', async () => undefined));
    hasFocus.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(result).toEqual({});
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(8000);
    expect(result.error.reason).toBe('dismissed');
  });

  it('opens the system browser without a window, and times out', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const result = settled(waitForSkillAccount(undefined, 'https://market', async () => undefined));
    expect(open).toHaveBeenCalledWith('https://market', '_blank');
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 4000);
    expect(result.error.reason).toBe('timeout');
  });

  it('reports a sign-in the provider or Market refused', async () => {
    const popup = openPopup();
    const check = vi.fn();
    const result = settled(waitForSkillAccount(popup, 'https://market', check));
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'LOBEHUB_SKILL_ACCOUNT_AUTH_FAILURE' },
        origin: window.location.origin,
        source: popup,
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(result.error.reason).toBe('failed');
    expect(check).not.toHaveBeenCalled();
  });

  it('says so when nothing came of the system browser', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    hasFocus.mockReturnValue(true);
    const result = settled(waitForSkillAccount(undefined, 'https://market', async () => undefined));
    await vi.advanceTimersByTimeAsync(34_000);
    expect(result.error.reason).toBe('failed');
  });

  it('reports a blocked window', async () => {
    await expect(waitForSkillAccount(null, 'x', async () => 1)).rejects.toMatchObject({
      reason: 'blocked',
    });
  });
});

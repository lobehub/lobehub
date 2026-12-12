import { afterEach, describe, expect, it, vi } from 'vitest';

import { isPageVisible, setDesktopWindowHidden } from './pageVisibility';

describe('pageVisibility', () => {
  afterEach(() => {
    setDesktopWindowHidden(false);
  });

  it('should report hidden while the desktop window is hidden even though the document reads visible', () => {
    expect(document.visibilityState).toBe('visible');
    expect(isPageVisible()).toBe(true);

    setDesktopWindowHidden(true);
    expect(isPageVisible()).toBe(false);

    setDesktopWindowHidden(false);
    expect(isPageVisible()).toBe(true);
  });

  it('should dispatch visibilitychange once per actual change', () => {
    const listener = vi.fn();
    document.addEventListener('visibilitychange', listener);

    setDesktopWindowHidden(true);
    setDesktopWindowHidden(true);
    setDesktopWindowHidden(false);

    document.removeEventListener('visibilitychange', listener);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

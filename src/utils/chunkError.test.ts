import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHUNK_RELOAD_TTL, ChunkLoadError, isChunkLoadError } from './chunkError';

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));

vi.mock('@lobehub/ui', () => ({ toast: { error: toastError } }));

const RELOAD_KEY = 'lobe-chunk-reload';
const chunkError = () => new TypeError('Failed to fetch dynamically imported module: /a.js');

const reload = vi.fn();
const originalLocation = window.location;

// The module keeps per-page state (handled errors, a pending reload), so each
// load stands for a fresh page in the same tab; sessionStorage carries over.
const loadPage = async () => {
  vi.resetModules();
  return import('./chunkError');
};

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, reload },
    writable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionStorage.clear();
  reload.mockReset();
  toastError.mockReset();
});

afterAll(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: originalLocation,
    writable: true,
  });
});

describe('isChunkLoadError', () => {
  it.each([
    'Failed to fetch dynamically imported module: https://web-assets.lobehub.com/assets/a.js',
    'error loading dynamically imported module: https://web-assets.lobehub.com/assets/a.js',
    'Importing a module script failed.',
    'Failed to load module script: Expected a JavaScript module script',
    'Loading chunk 42 failed.',
    'Loading CSS chunk 7 failed.',
  ])('matches the browser error "%s"', (message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('matches the error our lazy loaders throw for an empty import by its name', () => {
    const error = new ChunkLoadError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ChunkLoadError');
    expect(error.message).toBe(
      'Dynamic import resolved to undefined. This usually means a chunk failed to load.',
    );
    expect(isChunkLoadError(error)).toBe(true);
    expect(isChunkLoadError(new ChunkLoadError('no pattern in this message'))).toBe(true);
  });

  it.each([
    ['an unrelated error', new Error('Element type is invalid')],
    ['undefined', undefined],
    ['null', null],
  ])('ignores %s', (_, error) => {
    expect(isChunkLoadError(error)).toBe(false);
  });
});

describe('notifyChunkError', () => {
  it('reloads silently on the first chunk error and records when it did', async () => {
    const { notifyChunkError } = await loadPage();

    notifyChunkError(chunkError());

    expect(reload).toHaveBeenCalledOnce();
    expect(toastError).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBe(String(Date.now()));
  });

  it('acts once on an error that surfaces several times', async () => {
    const { notifyChunkError } = await loadPage();
    const error = chunkError();

    notifyChunkError(error);
    notifyChunkError(error);

    expect(reload).toHaveBeenCalledOnce();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('toasts and reloads after five seconds when the chunk still fails right after the silent reload', async () => {
    (await loadPage()).notifyChunkError(chunkError());
    reload.mockClear();

    const { notifyChunkError } = await loadPage();
    notifyChunkError(chunkError());
    notifyChunkError(chunkError());

    expect(toastError).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4999);
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('keeps later failures on the delayed path until the TTL has passed', async () => {
    (await loadPage()).notifyChunkError(chunkError());
    reload.mockClear();
    vi.advanceTimersByTime(CHUNK_RELOAD_TTL - 1);

    (await loadPage()).notifyChunkError(chunkError());

    expect(toastError).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads silently again once the TTL has passed since the last silent reload', async () => {
    // The silent reload recovered the tab; it stays open until the next release.
    (await loadPage()).notifyChunkError(chunkError());
    reload.mockClear();
    vi.advanceTimersByTime(CHUNK_RELOAD_TTL);

    (await loadPage()).notifyChunkError(chunkError());

    expect(reload).toHaveBeenCalledOnce();
    expect(toastError).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBe(String(Date.now()));
  });

  it('reads the flag written before it carried a timestamp as expired', async () => {
    sessionStorage.setItem(RELOAD_KEY, '1');

    (await loadPage()).notifyChunkError(chunkError());

    expect(reload).toHaveBeenCalledOnce();
    expect(toastError).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBe(String(Date.now()));
  });

  it('reads a reload time ahead of the clock as expired and records the current time', async () => {
    sessionStorage.setItem(RELOAD_KEY, String(Date.now() + CHUNK_RELOAD_TTL));

    (await loadPage()).notifyChunkError(chunkError());
    expect(reload).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(RELOAD_KEY)).toBe(String(Date.now()));
    reload.mockClear();

    // The flag now holds a real reload time, so the next failure cannot loop.
    (await loadPage()).notifyChunkError(chunkError());
    expect(reload).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledOnce();
  });

  it('stays on the delayed path when sessionStorage cannot be read', async () => {
    vi.spyOn(sessionStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const { notifyChunkError } = await loadPage();

    expect(() => notifyChunkError(chunkError())).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledOnce();
  });

  it('stays on the delayed path when the silent reload cannot be recorded', async () => {
    vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { notifyChunkError } = await loadPage();

    expect(() => notifyChunkError(chunkError())).not.toThrow();
    expect(reload).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledOnce();
  });
});

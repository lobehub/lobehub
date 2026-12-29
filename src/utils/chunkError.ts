import { toast } from '@lobehub/ui';

const CHUNK_ERROR_PATTERNS = [
  'Failed to fetch dynamically imported module', // Chrome / Vite
  'error loading dynamically imported module', // Firefox
  'Importing a module script failed', // Safari
  'Failed to load module script', // Safari variant
  'Loading chunk', // Webpack
  'Loading CSS chunk', // Webpack CSS
  'ChunkLoadError', // Webpack error name, and our own `ChunkLoadError` below
];

/**
 * Thrown by our lazy loaders (`dynamic()`, the router's lazy routes) when an
 * `import()` settles without a module. The browser's own chunk errors already
 * match a pattern above; this one is matched by its name, so it reaches the
 * same reload recovery instead of the generic error page.
 */
export class ChunkLoadError extends Error {
  constructor(
    message = 'Dynamic import resolved to undefined. This usually means a chunk failed to load.',
  ) {
    super(message);
    this.name = 'ChunkLoadError';
  }
}

/**
 * Detect whether an error (or its message) was caused by a failed chunk / dynamic import.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;

  const name = (error as Error).name ?? '';
  const message = (error as Error).message ?? String(error);
  const combined = `${name} ${message}`;

  return CHUNK_ERROR_PATTERNS.some((p) => combined.includes(p));
}

const RELOAD_KEY = 'lobe-chunk-reload';

/**
 * How long a silent reload keeps the next chunk error on the toast path. Long
 * enough that a chunk still missing right after the reload cannot loop the
 * silent reload; short enough that a later release in the same tab is again
 * recovered silently.
 */
export const CHUNK_RELOAD_TTL = 60 * 60 * 1000;

// The flag holds the time of the last silent reload. Anything that is not a
// time within the TTL — no flag, the '1' written before it carried a
// timestamp, or a time ahead of a clock that was set back — reads as expired.
function canReloadSilently(): boolean {
  try {
    const elapsed = Date.now() - Number(sessionStorage.getItem(RELOAD_KEY));
    return !(elapsed >= 0 && elapsed < CHUNK_RELOAD_TTL);
  } catch {
    return false;
  }
}

// A silent reload that cannot be recorded could repeat on every load, so a
// storage failure leaves the error on the delayed path instead.
function recordSilentReload(): boolean {
  try {
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

const notifiedErrors = new WeakSet<object>();
let reloadScheduled = false;

// One failed import() surfaces several times — `vite:preloadError`, then the
// rethrown `unhandledrejection`, then the router ErrorBoundary render — all
// carrying the same Error instance. Only the first one may act on it.
function isAlreadyNotified(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (notifiedErrors.has(error)) return true;

  notifiedErrors.add(error);
  return false;
}

/**
 * Reload immediately on the first chunk error, then delay subsequent attempts
 * until {@link CHUNK_RELOAD_TTL} has passed since that silent reload.
 */
export function notifyChunkError(error?: unknown): void {
  if (isAlreadyNotified(error)) return;

  if (canReloadSilently() && recordSilentReload()) {
    window.location.reload();
    return;
  }

  // This tab already reloaded silently within the TTL: show the update toast
  // for five seconds before retrying the reload.
  toast.error({
    description: 'There is a new version for the web app. Refresh the page to update',
    id: 'lobe-chunk-error',
  });
  if (!reloadScheduled) {
    reloadScheduled = true;
    window.setTimeout(() => window.location.reload(), 5000);
  }
}

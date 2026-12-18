const DEFAULT_ABORT_SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];

/**
 * Runs an async operation with an `AbortSignal` that aborts when any of the
 * specified process signals arrive (default: `SIGINT`, `SIGTERM`), and always
 * removes the registered signal listeners once the operation settles.
 */
export async function runWithSignalAbort<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  signals: readonly NodeJS.Signals[] = DEFAULT_ABORT_SIGNALS,
): Promise<T> {
  const controller = new AbortController();
  const listeners = signals.map((sig) => {
    const handler = () => {
      if (!controller.signal.aborted) {
        controller.abort(sig);
      }
    };
    process.once(sig, handler);
    return [sig, handler] as const;
  });

  try {
    return await fn(controller.signal);
  } finally {
    for (const [sig, handler] of listeners) {
      process.off(sig, handler);
    }
  }
}

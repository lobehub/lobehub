// Fixture: the shared signal lifecycle wrapper implementation itself.
export async function runWithSignalAbort<T>(
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onSignal = () => controller.abort();

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    return await task(controller.signal);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

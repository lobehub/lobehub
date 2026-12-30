import { summarizePoolError } from '@/database/core/poolErrors';

type ProcessErrorEvent = 'uncaughtException' | 'unhandledRejection';

type ProcessErrorGlobal = typeof globalThis & {
  __lobeHonoProcessErrorHandlers?: Record<ProcessErrorEvent, (error: unknown) => void>;
};

// A summary, not the error itself: a pg pool error carries its client, connection string included.
const logAs = (event: ProcessErrorEvent) => (error: unknown) =>
  console.error(`[process] ${event}:`, summarizePoolError(error));

/**
 * Logs errors nothing caught instead of letting Node exit, which would cut every other request in
 * the process. The Next.js server did the same. Sentry's own handler exits only when no other
 * listener is registered; it reports the first uncaught exception of a process, so later ones are
 * only in this log.
 *
 * This is the last line of defence, not a place to rely on: an emitter that can fail needs its own
 * `'error'` listener (`observePoolErrors` for a Postgres pool).
 */
export const installProcessErrorHandlers = () => {
  const processGlobal = globalThis as ProcessErrorGlobal;
  // The dev server evaluates its modules again on every edit; keep one pair of handlers.
  const previous = processGlobal.__lobeHonoProcessErrorHandlers;
  const handlers = {
    uncaughtException: logAs('uncaughtException'),
    unhandledRejection: logAs('unhandledRejection'),
  };
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    if (previous) process.off(event, previous[event]);
    process.on(event, handlers[event]);
  }
  processGlobal.__lobeHonoProcessErrorHandlers = handlers;
};

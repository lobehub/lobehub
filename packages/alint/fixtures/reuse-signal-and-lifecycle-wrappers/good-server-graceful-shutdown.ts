// Fixture: process-wide server entrypoint orchestrating multi-stage graceful shutdown.
import type { Server } from 'node:http';

import { closeDatabasePool } from './db';
import { flushTelemetry } from './telemetry';

export function registerServerShutdown(server: Server): void {
  let closing = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (closing) return;
    closing = true;
    console.info(`Received ${signal}, draining HTTP server...`);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await closeDatabasePool();
    await flushTelemetry();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

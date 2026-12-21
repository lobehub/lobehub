import { honoExtensions } from '@/server/router-hono/extensions';

import { bootstrapServer } from './bootstrap';
import app from './index';

// Vercel runs the app as a function per request instead of a long-lived listener, so it gets the
// same bootstrap as standalone.ts but no HTTP server, lifecycle port or graceful shutdown.
await honoExtensions.bootstrap?.();
await bootstrapServer(process.env, { registerTelemetry: honoExtensions.registerTelemetry });

export default app;

import type { MiddlewareHandler } from 'hono';

import { runAsLongWork } from '@/server/utils/scheduleAfterResponse';

/**
 * For a route that starts runs and then goes on, with other runs or with what follows from the one
 * that ended. The runs begin while it does.
 */
export const longWork = (): MiddlewareHandler => (_, next) => runAsLongWork(next);

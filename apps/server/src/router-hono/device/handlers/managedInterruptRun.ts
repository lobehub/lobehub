import type { Context } from 'hono';
import { z } from 'zod';

import { getServerDB } from '@/database/core/web-server';
import { validateManagedDeviceJWT } from '@/libs/trpc/utils/internalJwt';
import { interruptManagedDeviceRun } from '@/server/services/aiAgent/managedDeviceRuns';

import { NO_STORE } from './managedDeviceToken';

const requestSchema = z.strictObject({ operationId: z.string().min(1).max(128) });

/**
 * POST /api/device/managed/interrupt-run — a managed cloud device came back
 * and found a run in its registry whose process is gone: stop it the way the
 * Stop button would. The managed counterpart of `aiAgent.interruptTask`,
 * which its token cannot call, and narrower: only a local CLI run dispatched
 * to the device the token names.
 *
 * 200 with the stop's outcome; 404 for an operation that is not one of this
 * device's runs (or does not exist); 401 without a valid managed device token.
 */
export async function managedInterruptRun(c: Context): Promise<Response> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(c.req.header('authorization') ?? '');
  const principal = bearer && (await validateManagedDeviceJWT(bearer[1]));
  if (!principal) return c.json({ error: 'Unauthorized' }, 401, NO_STORE);

  const body = requestSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid request body' }, 400, NO_STORE);

  const result = await interruptManagedDeviceRun(
    await getServerDB(),
    principal,
    body.data.operationId,
  );
  return result ? c.json(result, 200, NO_STORE) : c.json({ error: 'Not found' }, 404, NO_STORE);
}

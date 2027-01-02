import type { Context } from 'hono';
import { z } from 'zod';

import { validateManagedDeviceJWT } from '@/libs/trpc/utils/internalJwt';
import {
  redeemHandExecEnv,
  redeemRunCredentials,
} from '@/server/services/managedDeviceCredential/run';

import { NO_STORE } from './managedDeviceToken';

const requestSchema = z.strictObject({ ticket: z.string().min(1).max(128) });

/** POST /api/device/managed/run-credentials — the environment of one dispatched agent run or Hand exec. */
export async function managedRunCredentials(c: Context): Promise<Response> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(c.req.header('authorization') ?? '');
  const principal = bearer && (await validateManagedDeviceJWT(bearer[1]));
  if (!principal) return c.json({ error: 'Unauthorized' }, 401, NO_STORE);

  const body = requestSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid request body' }, 400, NO_STORE);
  const env = await redeemRunCredentials(body.data.ticket, principal);
  if (env) return c.json({ env }, 200, NO_STORE);

  const handEnv = await redeemHandExecEnv(body.data.ticket, principal);
  return handEnv
    ? c.json({ ...handEnv, env: handEnv.credentials ?? {} }, 200, NO_STORE)
    : c.json({ error: 'Unavailable' }, 403, NO_STORE);
}

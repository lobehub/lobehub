import type { Context } from 'hono';
import { z } from 'zod';

import { validateManagedDeviceJWT } from '@/libs/trpc/utils/internalJwt';

import { NO_STORE } from './managedDeviceToken';

const requestSchema = z.strictObject({ ticket: z.string().min(1).max(128) });

/** POST /api/device/managed/credential-command — accepts no caller-supplied command or scope. */
export async function managedCredentialCommand(c: Context): Promise<Response> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(c.req.header('authorization') ?? '');
  const principal = bearer && (await validateManagedDeviceJWT(bearer[1]));
  if (!principal) return c.json({ error: 'Unauthorized' }, 401, NO_STORE);

  const body = requestSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Invalid request body' }, 400, NO_STORE);
  try {
    const { redeemManagedCredentialCommand } =
      await import('@/server/services/managedDeviceCredential/command');
    const result = await redeemManagedCredentialCommand(body.data.ticket, principal);
    if (result) return c.json(result, 200, NO_STORE);
  } catch {
    // Do not hand any exception from the credential path to Hono's error logger.
  }
  return c.json({ error: 'Command unavailable' }, 403, NO_STORE);
}

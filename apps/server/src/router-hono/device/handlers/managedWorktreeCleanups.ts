import debug from 'debug';
import type { Context } from 'hono';

import { getServerDB } from '@/database/core/web-server';
import { validateManagedDeviceJWT } from '@/libs/trpc/utils/internalJwt';
import { drainManagedDeviceWorktreeCleanups } from '@/server/services/worktreeCleanup/managedDevice';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import { NO_STORE } from './managedDeviceToken';

const log = debug('lobe-server:managed-worktree-cleanups');

/**
 * POST /api/device/managed/drain-worktree-cleanups — a managed cloud device
 * just connected to the gateway: run the worktree cleanups that waited for it.
 * The managed-device counterpart of `device.drainWorktreeCleanups`, which its
 * token cannot call. Takes no body: the device is the one the token names.
 *
 * 202 once scheduled (the cleanups run over the gateway after the response),
 * 401 without a valid managed device token.
 */
export async function managedWorktreeCleanups(c: Context): Promise<Response> {
  const bearer = /^Bearer ([^\s,]+)$/i.exec(c.req.header('authorization') ?? '');
  const principal = bearer && (await validateManagedDeviceJWT(bearer[1]));
  if (!principal) return c.json({ error: 'Unauthorized' }, 401, NO_STORE);

  afterUnscoped(async () => {
    const summary = await drainManagedDeviceWorktreeCleanups(await getServerDB(), principal);
    if (summary && Object.keys(summary.results).length > 0)
      log('drained worktree cleanups for %s: %o', principal.deviceId, summary.results);
  });
  return c.json({ scheduled: true }, 202, NO_STORE);
}

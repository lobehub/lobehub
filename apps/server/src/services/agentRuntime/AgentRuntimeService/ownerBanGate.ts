import debug from 'debug';
import { eq } from 'drizzle-orm';

import { users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

const log = debug('lobe-server:agent-runtime-service');

/**
 * Whether the account that owns this run has been banned since the run was
 * created.
 *
 * A ban only stops new requests: each request re-reads the user, but a run
 * already in flight keeps executing steps (and their tool calls) as the
 * `userId` it captured at creation. Re-reading here means a ban cannot survive
 * a step boundary.
 *
 * A ban past its `banExpires` no longer counts, matching the request-time
 * check. Fails open: a read failure must not end every run on a database blip,
 * and the next step reads again.
 */
export async function isRunOwnerBanned(
  db: LobeChatDatabase,
  userId: string,
  operationId: string,
  stepIndex: number,
): Promise<boolean> {
  try {
    const [user] = await db
      .select({ banExpires: users.banExpires, banned: users.banned })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user?.banned) return false;

    return !user.banExpires || user.banExpires > new Date();
  } catch (error) {
    log('[%s][%d] Run owner ban check failed: %O', operationId, stepIndex, error);
    return false;
  }
}

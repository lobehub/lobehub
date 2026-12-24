import { eq, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/**
 * Notes the device a turn works on. A message that names another one does not
 * join the turn (`canJoinTurn`).
 */
export async function noteDevice(db: LobeChatDatabase, turnId: string, deviceId: string) {
  const loop = sql`${agentOperations.metadata} -> 'loop'`;
  const settings = sql`jsonb_build_object('followUpSettings',
    coalesce(${loop} -> 'followUpSettings', '{}'::jsonb) || jsonb_build_object('deviceId', ${deviceId}::text))`;
  await db
    .update(agentOperations)
    .set({
      metadata: sql`jsonb_set(${agentOperations.metadata}, '{loop}', (${loop}) || ${settings})`,
    })
    .where(eq(agentOperations.id, turnId));
}

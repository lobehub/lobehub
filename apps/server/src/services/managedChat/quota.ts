import { and, eq, gt, sql } from 'drizzle-orm';

import { managedChatQuotas } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

export const takeManagedChatRequest = async (db: LobeChatDatabase, userId: string) => {
  const [updated] = await db
    .update(managedChatQuotas)
    .set({ remaining: sql`${managedChatQuotas.remaining} - 1` })
    .where(and(eq(managedChatQuotas.userId, userId), gt(managedChatQuotas.remaining, 0)))
    .returning({ remaining: managedChatQuotas.remaining });

  return updated !== undefined;
};

import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { users, userSettings } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/** Of the given users, those automatic memory may run for: memory switched on and not banned. */
export const filterMemoryEnabledUserIds = async (
  db: LobeChatDatabase,
  userIds: string[],
): Promise<string[]> => {
  if (userIds.length === 0) return [];

  const rows = await db
    .select({ id: users.id })
    .from(users)
    .leftJoin(userSettings, eq(users.id, userSettings.id))
    .where(
      and(
        inArray(users.id, userIds),
        sql`COALESCE(${users.banned}, false) = false`,
        // Memory is on until the user turns it off.
        sql`COALESCE((${userSettings.memory} ->> 'enabled')::boolean, true) = true`,
      ),
    )
    .orderBy(asc(users.id));

  return rows.map((row) => row.id);
};

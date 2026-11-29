import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text } from 'drizzle-orm/pg-core';

import { users } from './user';

export const managedChatQuotas = pgTable(
  'managed_chat_quotas',
  {
    remaining: integer('remaining').notNull(),
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [check('managed_chat_quotas_remaining_nonnegative', sql`${table.remaining} >= 0`)],
);

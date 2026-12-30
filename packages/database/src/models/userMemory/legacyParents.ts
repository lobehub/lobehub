import { sql } from 'drizzle-orm';

import { userMemoriesContexts } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/**
 * The memory ids in a context's legacy `user_memory_ids` list, one row each, for a lateral join.
 *
 * Expanding the list lets Postgres look each memory up by primary key. Joining on
 * `user_memory_ids ? user_memories.id` has no index to use that way and compares every memory of
 * the user with every context: 40 million pairs for 10,000 memories and 4,000 contexts.
 * Distinct, because an id repeated in the list is still one parent.
 */
export const contextMemoryIds = (db: LobeChatDatabase) =>
  db
    .selectDistinct({ memoryId: sql<string>`listed.id`.as('memory_id') })
    .from(
      sql`jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(${userMemoriesContexts.userMemoryIds}) = 'array'
          THEN ${userMemoriesContexts.userMemoryIds}
          ELSE '[]'::jsonb
        END
      ) AS listed(id)`,
    )
    .as('context_memory_ids');

import { and, asc, desc, eq, gt, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userPersonaDocuments,
  users,
  userSettings,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { visibleMemoryState } from '../../utils/memoryVisibility';
import { notTrashed } from '../../utils/softDelete';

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

const PERSONA_LAYERS = ['identity', 'preference', 'context', 'activity'] as const;
export type PersonaSourceLayer = (typeof PERSONA_LAYERS)[number];

const livePersonaMemory = and(
  notTrashed(userMemories.isDeleted),
  visibleMemoryState(userMemories.state),
  inArray(userMemories.memoryLayer, [...PERSONA_LAYERS]),
);

/**
 * Of the given users, those whose persona is due for an update.
 *
 * - No persona yet: due as soon as there are `minMemories` memories to write one from.
 * - Has one: due when nothing touched it since `updatedBefore` and something was remembered after
 *   it was last touched. Nothing new means nothing to rewrite.
 *
 * `updated_at` of a memory is no sign of news: reading a memory bumps it too.
 */
export const filterPersonaDueUserIds = async (
  db: LobeChatDatabase,
  userIds: string[],
  { minMemories, updatedBefore }: { minMemories: number; updatedBefore: Date },
): Promise<string[]> => {
  if (userIds.length === 0) return [];

  const hasPersona = sql`COALESCE(btrim(${userPersonaDocuments.persona}), '') <> ''`;
  const ownMemory = and(eq(userMemories.userId, users.id), livePersonaMemory);
  const enoughMemories = db
    .select({ id: userMemories.id })
    .from(userMemories)
    .where(ownMemory)
    .limit(minMemories);
  const newMemory = db
    .select({ id: userMemories.id })
    .from(userMemories)
    .where(
      and(
        ownMemory,
        or(
          gt(userMemories.createdAt, userPersonaDocuments.updatedAt),
          gt(userMemories.capturedAt, userPersonaDocuments.updatedAt),
        ),
      ),
    );

  const rows = await db
    .select({ id: users.id })
    .from(users)
    .leftJoin(
      userPersonaDocuments,
      and(eq(userPersonaDocuments.userId, users.id), eq(userPersonaDocuments.profile, 'default')),
    )
    .where(
      and(
        inArray(users.id, userIds),
        or(
          and(
            sql`NOT (${hasPersona})`,
            gte(sql`(SELECT count(*) FROM ${enoughMemories} AS enough)`, minMemories),
          ),
          and(
            hasPersona,
            lt(userPersonaDocuments.updatedAt, updatedBefore),
            sql`EXISTS ${newMemory}`,
          ),
        ),
      ),
    )
    .orderBy(asc(users.id));

  return rows.map((row) => row.id);
};

export interface PersonaSourceMemory {
  content: string | null;
  createdAt: Date;
  id: string;
  /** When the memory last got news: the newest evidence of a matter, else when it was captured. */
  lastSeenAt: Date;
  layer: PersonaSourceLayer;
  title: string | null;
}

/** The newest memories of each layer a persona is written from, newest first within a layer. */
export const listPersonaSourceMemories = async (
  db: LobeChatDatabase,
  userId: string,
  limits: Record<PersonaSourceLayer, number>,
): Promise<PersonaSourceMemory[]> => {
  const lastSeenAt =
    sql`COALESCE(${userMemoriesContexts.lastEvidenceAt}, ${userMemories.capturedAt})`.mapWith(
      userMemories.capturedAt,
    );

  const lists = await Promise.all(
    PERSONA_LAYERS.map(async (layer) => {
      const rows = await db
        .select({
          content: userMemories.summary,
          createdAt: userMemories.createdAt,
          details: userMemories.details,
          id: userMemories.id,
          lastSeenAt,
          title: userMemories.title,
        })
        .from(userMemories)
        .leftJoin(userMemoriesContexts, eq(userMemoriesContexts.userMemoryId, userMemories.id))
        .leftJoin(userMemoriesActivities, eq(userMemoriesActivities.userMemoryId, userMemories.id))
        .where(
          and(
            eq(userMemories.userId, userId),
            livePersonaMemory,
            eq(userMemories.memoryLayer, layer),
            // Evidence filed under a matter is already told by the matter itself.
            or(
              sql`${userMemoriesActivities.type} IS NULL`,
              ne(userMemoriesActivities.type, 'context_evidence'),
            ),
          ),
        )
        .orderBy(desc(lastSeenAt), desc(userMemories.id))
        .limit(limits[layer]);
      return rows.map(({ content, details, ...row }) => ({
        ...row,
        content: content?.trim() || details,
        layer,
      }));
    }),
  );
  return lists.flat();
};

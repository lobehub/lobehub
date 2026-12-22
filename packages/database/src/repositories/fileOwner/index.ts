import type { FileOwnerKind, FileOwnerType } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { files } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';

/**
 * Binds the owning object to files uploaded for it before it existed (a
 * message's attachments, a page's images). Only `userId`'s own files of that
 * owner type whose owner id is still empty are bound, so a file re-sent from an
 * earlier message keeps that message, and nobody can claim another user's file.
 * With a `kind`, only files uploaded for that kind of object are bound: a
 * workspace logo reused as an agent's avatar stays the workspace's.
 *
 * @returns the ids that were bound
 */
export const bindFileOwner = async (
  db: LobeChatDatabase | Transaction,
  {
    fileIds,
    owner,
    userId,
  }: {
    fileIds: string[];
    owner: { id: string; kind?: FileOwnerKind; type: FileOwnerType };
    userId: string;
  },
): Promise<string[]> => {
  if (fileIds.length === 0) return [];

  const rows = await db
    .update(files)
    .set({ ownerId: owner.id })
    .where(
      and(
        inArray(files.id, fileIds),
        eq(files.userId, userId),
        eq(files.ownerType, owner.type),
        isNull(files.ownerId),
        owner.kind ? sql`${files.metadata}->>'ownerKind' = ${owner.kind}` : undefined,
      ),
    )
    .returning({ id: files.id });

  return rows.map((row) => row.id);
};

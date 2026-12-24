import type { FileRefKind, FileRefType } from '@lobechat/types';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { files } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';

/**
 * Binds the owning object to files uploaded for it before it existed (a
 * message's attachments, a page's images). Only `userId`'s own files of that
 * ref type whose ref id is still empty are bound, so a file re-sent from an
 * earlier message keeps that message, and nobody can claim another user's file.
 * With a `kind`, only files uploaded for that kind of object are bound: a
 * workspace logo reused as an agent's avatar stays the workspace's.
 *
 * @returns the ids that were bound
 */
export const bindFileRef = async (
  db: LobeChatDatabase | Transaction,
  {
    fileIds,
    ref,
    userId,
  }: {
    fileIds: string[];
    ref: { id: string; kind?: FileRefKind; type: FileRefType };
    userId: string;
  },
): Promise<string[]> => {
  if (fileIds.length === 0) return [];

  const rows = await db
    .update(files)
    .set({ refId: ref.id })
    .where(
      and(
        inArray(files.id, fileIds),
        eq(files.userId, userId),
        eq(files.refType, ref.type),
        isNull(files.refId),
        ref.kind ? sql`${files.metadata}->>'refKind' = ${ref.kind}` : undefined,
      ),
    )
    .returning({ id: files.id });

  return rows.map((row) => row.id);
};

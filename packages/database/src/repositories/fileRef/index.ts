import type { FileRefKind, FileRefType } from '@lobechat/types';
import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';

import { agentsFiles, files, knowledgeBaseFiles } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { ATTACHED_ON_UPLOAD_MS } from '../fileRefBackfill';

/** Ref types a sent message makes: the fresh uploads it carries are its attachments. */
const SENT_ATTACHMENT_REF_TYPES = new Set<FileRefType>(['message', 'channel_message']);

/**
 * A library file only because its upload named no ref (`files.metadata.refDefaulted`),
 * uploaded within {@link ATTACHED_ON_UPLOAD_MS}, and never put in a folder, a library or
 * on an agent. A message that sends such a file is what it was uploaded for (Lobot names
 * no ref); a file the user chose for the Drive, or kept there a while, stays there.
 */
const freshDefaultedUpload = () =>
  and(
    eq(files.refType, 'library'),
    sql`${files.metadata}->>'refDefaulted' = 'true'`,
    gte(files.createdAt, sql`now() - make_interval(secs => ${ATTACHED_ON_UPLOAD_MS / 1000})`),
    isNull(files.parentId),
    sql`not exists (select 1 from ${knowledgeBaseFiles} where ${knowledgeBaseFiles.fileId} = ${files.id})`,
    sql`not exists (select 1 from ${agentsFiles} where ${agentsFiles.fileId} = ${files.id})`,
  );

/**
 * Binds the owning object to files uploaded for it before it existed (a
 * message's attachments, a page's images). Only `userId`'s own files of that
 * ref type whose ref id is still empty are bound, so a file re-sent from an
 * earlier message keeps that message, and nobody can claim another user's file.
 * With a `kind`, only files uploaded for that kind of object are bound: a
 * workspace logo reused as an agent's avatar stays the workspace's. A message
 * also claims the fresh uploads it sends that named no ref
 * ({@link freshDefaultedUpload}), moving them out of the Drive.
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

  const claimsDefaulted = SENT_ATTACHMENT_REF_TYPES.has(ref.type);

  const rows = await db
    .update(files)
    .set({
      refId: ref.id,
      ...(claimsDefaulted && {
        metadata: sql`${files.metadata} - 'refDefaulted'`,
        refType: ref.type,
      }),
    })
    .where(
      and(
        inArray(files.id, fileIds),
        eq(files.userId, userId),
        claimsDefaulted
          ? or(eq(files.refType, ref.type), freshDefaultedUpload())
          : eq(files.refType, ref.type),
        isNull(files.refId),
        ref.kind ? sql`${files.metadata}->>'refKind' = ${ref.kind}` : undefined,
      ),
    )
    .returning({ id: files.id });

  return rows.map((row) => row.id);
};

import type { FileAccessScope } from '@lobechat/types';
import { FileSource, LIBRARY_HIDDEN_FILE_SOURCES, ordinaryFileAccessScope } from '@lobechat/types';
import { and, eq, exists, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { files } from '../schemas';
import type { LobeChatDatabase } from '../type';
import { VISITOR_EXPORT_PREFIX, type VisitorFileOwner } from './visitorFile';
import { buildWorkspaceWhere } from './workspace';

/** Agent-share provenance is an access boundary, not a file origin. */
export const notAgentShareFile = (metadata: AnyPgColumn) =>
  sql<boolean>`NOT COALESCE(${metadata} ? 'agentShare', false)`;

/** A withdrawn message or a removed generation must not make its file public by id. */
export const visitorFileId = () =>
  sql<string | null>`CASE WHEN starts_with(${files.url}, ${VISITOR_EXPORT_PREFIX})
    OR ${files.metadata} @> '{"visitorFile":true}'::jsonb THEN ${files.id} END`;

/** Pair with explicit attachment / output ids. Workspace visibility alone admits other members. */
export const visitorOwnsFile = (owner: VisitorFileOwner) =>
  and(
    buildWorkspaceWhere(owner, files),
    eq(files.userId, owner.userId),
    notAgentShareFile(files.metadata),
  );

/**
 * Files the user put in their library: owned by `library`, or uploaded before
 * owners were recorded. Attachments, page images, avatars and generated media
 * belong to their own object and list under 附件与生成 instead; a knowledge
 * base still lists every file filed into it.
 */
export const libraryOwnedFile = (ownerType: AnyPgColumn) =>
  or(isNull(ownerType), eq(ownerType, 'library'));

/** Files whose source belongs in ordinary library surfaces. */
export const libraryVisibleFileSource = (source: AnyPgColumn) =>
  or(isNull(source), notInArray(source, LIBRARY_HIDDEN_FILE_SOURCES));

/**
 * An uploader keeps their own conversation attachments in the library, the only
 * place they can unshare or delete one; other members never list them.
 */
export const ownChatAttachment = (source: AnyPgColumn, fileUserId: AnyPgColumn, userId: string) =>
  and(eq(source, FileSource.ChatAttachment), eq(fileUserId, userId));

/** Files that belong in ordinary library, knowledge, and search surfaces. */
export const libraryVisibleFile = (source: AnyPgColumn, metadata: AnyPgColumn) =>
  and(libraryVisibleFileSource(source), notAgentShareFile(metadata));

/** Match a file row against the caller's explicit access scope. */
export const fileMatchesAccessScope = (metadata: AnyPgColumn, accessScope: FileAccessScope) =>
  accessScope.type === 'agentShare'
    ? and(
        sql`${metadata} -> 'agentShare' ->> 'shareId' = ${accessScope.shareId}`,
        sql`${metadata} -> 'agentShare' ->> 'visitorUserId' = ${accessScope.visitorUserId}`,
      )
    : notAgentShareFile(metadata);

/** Match a file-derived document against the caller's explicit access scope. */
export const fileReferenceMatchesAccessScope = (
  db: Pick<LobeChatDatabase, 'select'>,
  fileId: AnyPgColumn,
  accessScope: FileAccessScope,
) =>
  accessScope.type === 'agentShare'
    ? exists(
        db
          .select({ id: files.id })
          .from(files)
          .where(and(eq(files.id, fileId), fileMatchesAccessScope(files.metadata, accessScope))),
      )
    : notExists(
        db
          .select({ id: files.id })
          .from(files)
          .where(and(eq(files.id, fileId), sql`COALESCE(${files.metadata} ? 'agentShare', false)`)),
      );

/** Exclude a document derived from an agent-share attachment. */
export const notAgentShareFileReference = (
  db: Pick<LobeChatDatabase, 'select'>,
  fileId: AnyPgColumn,
) => fileReferenceMatchesAccessScope(db, fileId, ordinaryFileAccessScope);

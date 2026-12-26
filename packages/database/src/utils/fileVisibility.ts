import type { AgentShareFileProvenance, FileAccessScope } from '@lobechat/types';
import { FileSource, LIBRARY_HIDDEN_FILE_SOURCES, ordinaryFileAccessScope } from '@lobechat/types';
import { and, eq, exists, inArray, isNull, notExists, notInArray, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { files, works, workVersions } from '../schemas';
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
 * refs were recorded. Attachments, page images, avatars and generated media
 * belong to their own object and list under 附件与生成 instead; a knowledge
 * base still lists every file filed into it.
 */
export const libraryOwnedFile = (refType: AnyPgColumn) =>
  or(isNull(refType), eq(refType, 'library'));

/** Files whose source belongs in ordinary library surfaces. */
export const libraryVisibleFileSource = (source: AnyPgColumn) =>
  or(isNull(source), notInArray(source, LIBRARY_HIDDEN_FILE_SOURCES));

/**
 * An uploader keeps their own conversation attachments in the library, the only
 * place they can unshare or delete one; other members never list them.
 */
export const ownChatAttachment = (source: AnyPgColumn, fileUserId: AnyPgColumn, userId: string) =>
  and(eq(source, FileSource.ChatAttachment), eq(fileUserId, userId));

/** Sources whose files a run or an editor stored for a Work. */
export const WORK_FILE_SOURCES = [FileSource.ToolResult, FileSource.WorkVersion];

/**
 * A file an agent delivered: the current version of a file Work the caller can
 * see. A run stores its outputs beside the images its tools returned
 * (`tool-result`), so the source alone hides the finished deck with them.
 * Superseded versions stay hidden.
 */
export const currentWorkFile = (
  db: Pick<LobeChatDatabase, 'select'>,
  scope: { userId: string; workspaceId?: string },
  cols: { id: AnyPgColumn; source: AnyPgColumn },
) =>
  and(
    inArray(cols.source, WORK_FILE_SOURCES),
    inArray(
      cols.id,
      db
        .select({ id: sql<string>`${workVersions.metadata} ->> 'fileId'` })
        .from(works)
        .innerJoin(workVersions, eq(workVersions.id, works.currentVersionId))
        .where(
          and(
            buildWorkspaceWhere(scope, works),
            eq(works.type, 'file'),
            notAgentShareFile(works.metadata),
          ),
        ),
    ),
  );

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

/** What to stamp on a row written under this scope; an ordinary row carries nothing. */
export const fileProvenanceOf = (
  accessScope?: FileAccessScope,
): AgentShareFileProvenance | undefined =>
  accessScope?.type === 'agentShare'
    ? { shareId: accessScope.shareId, visitorUserId: accessScope.visitorUserId }
    : undefined;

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

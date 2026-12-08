import {
  ARTBOARD_DEFAULT_PAGE_NAME,
  type ArtboardPhase,
  type ArtboardSnapshotEntry,
} from '@lobechat/types';
import { and, desc, eq, exists, inArray, isNull, or, sql } from 'drizzle-orm';

import { artboardBoards, artboardComments, artboardPages, artboards } from '../../schemas/artboard';
import { projects } from '../../schemas/project';
import { tasks } from '../../schemas/task';
import type { LobeChatDatabase, Transaction } from '../../type';
import { buildWorkspaceWhere } from '../../utils/workspace';
import type { ArtboardRow } from './types';

export type * from './types';

export type ArtboardDatabase = LobeChatDatabase | Transaction;

export interface ArtboardScope {
  userId: string;
  workspaceId?: string;
}

export class ArtboardRevisionConflictError extends Error {
  constructor() {
    super('Artboard changed; read it again before writing');
  }
}

export const artboardAccessWhere = (db: ArtboardDatabase, scope: ArtboardScope) =>
  and(
    buildWorkspaceWhere(scope, artboards),
    or(
      isNull(artboards.taskId),
      exists(
        db
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, artboards.taskId),
              buildWorkspaceWhere(scope, {
                isDeleted: tasks.isDeleted,
                userId: tasks.createdByUserId,
                visibility: tasks.visibility,
                workspaceId: tasks.workspaceId,
              }),
            ),
          ),
      ),
    ),
  );

export const accessibleArtboardIds = (db: ArtboardDatabase, scope: ArtboardScope) =>
  db.select({ id: artboards.id }).from(artboards).where(artboardAccessWhere(db, scope));

export interface CreateArtboardParams {
  content?: string | null;
  description?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  title: string;
  topicId?: string | null;
}

export interface UpdateArtboardParams {
  acceptanceId?: string | null;
  content?: string | null;
  description?: string | null;
  expectedRevision: number;
  phase?: ArtboardPhase;
  title?: string;
}

/** A row of the Docs artboard list: the board without its canvas, plus what the list shows. */
export interface ArtboardListRow {
  boardCount: number;
  createdAt: Date;
  description: string | null;
  id: string;
  openCommentCount: number;
  pageCount: number;
  phase: ArtboardPhase;
  projectId: string | null;
  projectName: string | null;
  revision: number;
  taskId: string | null;
  taskIdentifier: string | null;
  title: string;
  topicId: string | null;
  updatedAt: Date;
}

export class ArtboardModel {
  constructor(
    private db: ArtboardDatabase,
    private userId: string,
    private workspaceId?: string,
  ) {}

  withTransaction = (tx: Transaction) => new ArtboardModel(tx, this.userId, this.workspaceId);

  private get owner() {
    return { userId: this.userId, workspaceId: this.workspaceId ?? null };
  }

  private scope = () =>
    artboardAccessWhere(this.db, { userId: this.userId, workspaceId: this.workspaceId });

  create = (params: CreateArtboardParams): Promise<ArtboardRow> =>
    this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(artboards)
        .values({
          ...this.owner,
          content: params.content ?? null,
          description: params.description ?? null,
          projectId: params.projectId ?? null,
          taskId: params.taskId ?? null,
          title: params.title,
          topicId: params.topicId ?? null,
        })
        .returning();
      await tx
        .insert(artboardPages)
        .values({ ...this.owner, artboardId: row.id, name: ARTBOARD_DEFAULT_PAGE_NAME });
      return row;
    });

  findById = async (id: string): Promise<ArtboardRow | undefined> => {
    const [row] = await this.db
      .select()
      .from(artboards)
      .where(and(eq(artboards.id, id), this.scope()))
      .limit(1);
    return row;
  };

  listByTaskId = (taskId: string): Promise<ArtboardRow[]> =>
    this.db
      .select()
      .from(artboards)
      .where(and(eq(artboards.taskId, taskId), this.scope()))
      .orderBy(desc(artboards.updatedAt));

  listByProject = (projectId: string): Promise<ArtboardRow[]> =>
    this.db
      .select()
      .from(artboards)
      .where(and(eq(artboards.projectId, projectId), this.scope()))
      .orderBy(desc(artboards.updatedAt));

  listByTopic = (topicId: string): Promise<ArtboardRow[]> =>
    this.db
      .select()
      .from(artboards)
      .where(and(eq(artboards.topicId, topicId), this.scope()))
      .orderBy(desc(artboards.updatedAt));

  /** One page of every artboard the caller can reach, newest first, for the Docs artboard list. */
  listRecent = (limit = 100, offset = 0): Promise<ArtboardRow[]> =>
    this.db
      .select()
      .from(artboards)
      .where(this.scope())
      .orderBy(desc(artboards.updatedAt), desc(artboards.id))
      .limit(limit)
      .offset(offset);

  /**
   * The Docs artboard list: one page of boards with their project name, task
   * identifier and counts. The counts are correlated subqueries on indexed
   * `artboard_id` columns, bounded by the page size.
   */
  listSummaries = (limit = 100, offset = 0): Promise<ArtboardListRow[]> =>
    this.db
      .select({
        boardCount: sql<number>`(SELECT count(*)::int FROM ${artboardBoards} WHERE ${artboardBoards.artboardId} = ${artboards.id})`,
        createdAt: artboards.createdAt,
        description: artboards.description,
        id: artboards.id,
        openCommentCount: sql<number>`(SELECT count(*)::int FROM ${artboardComments} WHERE ${artboardComments.artboardId} = ${artboards.id} AND ${artboardComments.parentCommentId} IS NULL AND ${artboardComments.resolvedAt} IS NULL)`,
        pageCount: sql<number>`(SELECT count(*)::int FROM ${artboardPages} WHERE ${artboardPages.artboardId} = ${artboards.id})`,
        phase: artboards.phase,
        projectId: artboards.projectId,
        projectName: projects.name,
        revision: artboards.revision,
        taskId: artboards.taskId,
        taskIdentifier: tasks.identifier,
        title: artboards.title,
        topicId: artboards.topicId,
        updatedAt: artboards.updatedAt,
      })
      .from(artboards)
      .leftJoin(projects, eq(projects.id, artboards.projectId))
      .leftJoin(tasks, eq(tasks.id, artboards.taskId))
      .where(this.scope())
      .orderBy(desc(artboards.updatedAt), desc(artboards.id))
      .limit(limit)
      .offset(offset);

  /** The board most recently created in a conversation (not the most recently edited). */
  findNewestCreatedInTopic = async (topicId: string): Promise<ArtboardRow | undefined> => {
    const [row] = await this.db
      .select()
      .from(artboards)
      .where(and(eq(artboards.topicId, topicId), this.scope()))
      .orderBy(desc(artboards.createdAt))
      .limit(1);
    return row;
  };

  /** Link a task only while the board has none; returns undefined when another link won. */
  setTaskIfUnset = async (id: string, taskId: string): Promise<ArtboardRow | undefined> => {
    const [row] = await this.db
      .update(artboards)
      .set({ taskId, updatedAt: new Date() })
      .where(and(eq(artboards.id, id), isNull(artboards.taskId), this.scope()))
      .returning();
    return row;
  };

  setTask = async (id: string, taskId: string): Promise<ArtboardRow | undefined> => {
    const [row] = await this.db
      .update(artboards)
      .set({ taskId, updatedAt: new Date() })
      .where(and(eq(artboards.id, id), this.scope()))
      .returning();
    return row;
  };

  delete = async (id: string): Promise<void> => {
    await this.db.delete(artboards).where(and(eq(artboards.id, id), this.scope()));
  };

  // Recycle-bin internals only: the parent task is trashed, so `scope()` no longer sees these rows.
  private ownedRows = () =>
    buildWorkspaceWhere(
      { userId: this.userId, workspaceId: this.workspaceId },
      { userId: artboards.userId, workspaceId: artboards.workspaceId },
    );

  listByTrashedTaskIds = async (taskIds: string[]): Promise<ArtboardRow[]> => {
    if (taskIds.length === 0) return [];
    return this.db
      .select()
      .from(artboards)
      .where(and(inArray(artboards.taskId, taskIds), this.ownedRows()));
  };

  deleteForTrashPurge = async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return;
    await this.db.delete(artboards).where(and(inArray(artboards.id, ids), this.ownedRows()));
  };

  /** The structure revision and the row's updatedAt, which file-only writes also move. */
  getRevision = async (id: string): Promise<{ revision: number; updatedAt: Date } | undefined> => {
    const [row] = await this.db
      .select({ revision: artboards.revision, updatedAt: artboards.updatedAt })
      .from(artboards)
      .where(and(eq(artboards.id, id), this.scope()))
      .limit(1);
    return row;
  };

  /** Move updatedAt without a revision bump: the files changed, the structure did not. */
  touch = async (id: string): Promise<ArtboardRow | undefined> => {
    const [row] = await this.db
      .update(artboards)
      .set({ updatedAt: new Date() })
      .where(and(eq(artboards.id, id), this.scope()))
      .returning();
    return row;
  };

  /**
   * Merge screenshot entries into `metadata.snapshots` in one statement, so captures of different
   * pages can land concurrently. The revision stays (no board changed); updatedAt moves so open
   * viewers pick the new screenshot up.
   */
  mergeSnapshots = async (
    id: string,
    entries: Record<string, ArtboardSnapshotEntry>,
  ): Promise<void> => {
    if (Object.keys(entries).length === 0) return;
    await this.db
      .update(artboards)
      .set({
        metadata: sql`jsonb_set(coalesce(${artboards.metadata}, '{}'::jsonb), '{snapshots}', coalesce(${artboards.metadata} -> 'snapshots', '{}'::jsonb) || ${JSON.stringify(entries)}::jsonb)`,
      })
      .where(and(eq(artboards.id, id), this.scope()));
  };

  update = async (id: string, params: UpdateArtboardParams): Promise<ArtboardRow> => {
    const { expectedRevision, ...fields } = params;
    const [row] = await this.db
      .update(artboards)
      .set({ ...fields, revision: sql`${artboards.revision} + 1`, updatedAt: new Date() })
      .where(and(eq(artboards.id, id), eq(artboards.revision, expectedRevision), this.scope()))
      .returning();
    if (!row) throw new ArtboardRevisionConflictError();
    return row;
  };
}

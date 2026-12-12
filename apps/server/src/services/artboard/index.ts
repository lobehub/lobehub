import { randomUUID } from 'node:crypto';

import { ArtboardIdentifier } from '@lobechat/builtin-tool-artboard';
import type {
  ArtboardItem,
  ArtboardOp,
  ArtboardSnapshotEntry,
  ArtboardSnapshotRecordInput,
} from '@lobechat/types';
import {
  ARTBOARD_SNAPSHOT_DIR,
  artboardSnapshotKey,
  checkFinalizeReadiness,
  extractArtboardCssRefs,
  extractArtboardHtmlRefs,
  isArtboardSnapshotPath,
} from '@lobechat/types';
import pMap from 'p-map';

import { AcceptanceModel } from '@/database/models/acceptance';
import { AcceptanceFlowModel } from '@/database/models/acceptanceFlow';
import { ArtboardModel, type ArtboardRow } from '@/database/models/artboard';
import { ArtboardCommentModel } from '@/database/models/artboard/comment';
import { ArtboardStructureModel } from '@/database/models/artboard/structure';
import { ArtboardFileModel } from '@/database/models/artboardFile';
import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import { WorkModel } from '@/database/models/work';
import type { LobeChatDatabase } from '@/database/type';
import { FileService } from '@/server/services/file';
import { TaskService } from '@/server/services/task';

import {
  type ArtboardCommentInput,
  ArtboardCommentService,
  type ArtboardQuestionInput,
} from './comments';
import { artboardConflict, ArtboardServiceError, guardArtboard, requireRowId } from './errors';
import { artboardFileBasePath } from './fileAccess';
import {
  type ArtboardBlobStore,
  type ArtboardFileChanges,
  type ArtboardFilePlan,
  ArtboardFileService,
  type ArtboardFileUploadRequest,
  artboardFileUsage,
  createFileServiceArtboardBlobStore,
} from './files';
import { buildJourneyFlow } from './finalize';
import { applyArtboardOps, assertJourneyFilesKept } from './ops';
import {
  ARTBOARD_SOURCE_CONCURRENCY,
  type ArtboardSourceResolver,
  createArtboardSourceResolver,
} from './sources';
import { describeArtboard, toArtboardContent, toArtboardItem, withoutDraftPicks } from './view';

export type { ArtboardCommentInput, ArtboardQuestionInput } from './comments';
export type { ArtboardServiceErrorCode } from './errors';
export { ArtboardServiceError } from './errors';
export { describeArtboard } from './view';

export const ARTBOARD_TOOL_IDENTIFIER = ArtboardIdentifier;

export interface ArtboardContext {
  agentId?: string | null;
  taskId?: string | null;
  threadId?: string | null;
  topicId?: string | null;
}

export interface ArtboardCreateInput {
  description?: string | null;
  files?: ArtboardFileChanges;
  ops?: ArtboardOp[];
  taskId?: string | null;
  title: string;
}

export interface ArtboardWriteResult {
  artboard: ArtboardItem;
  changedIds: string[];
}

export interface ArtboardCreateResult extends ArtboardWriteResult {
  /** The task the board was linked to on creation; a board starts without one unless asked. */
  task: { id: string; identifier: string } | null;
}

/** One row of the Docs artboard list: enough to show, filter and open it, without the canvas. */
export interface ArtboardSummary {
  boardCount: number;
  description: string | null;
  id: string;
  openCommentCount: number;
  pageCount: number;
  phase: ArtboardRow['phase'];
  projectId: string | null;
  projectName: string | null;
  /** The public link while the board is published, otherwise null. */
  publishedUrl: string | null;
  revision: number;
  taskId: string | null;
  taskIdentifier: string | null;
  title: string;
  topicId: string | null;
  updatedAt: Date;
}

export interface ArtboardReadResult {
  artboard: ArtboardItem;
}

export interface ArtboardViewResult {
  artboard: ArtboardItem;
  fileBaseUrl: string | null;
}

export interface ArtboardFinalizeResult {
  acceptanceId: string;
  artboard: ArtboardItem;
}

export interface ArtboardServiceOptions {
  context?: ArtboardContext;
  fileStore?: ArtboardBlobStore;
  sources?: ArtboardSourceResolver;
}

const notFound = (id: string) =>
  new ArtboardServiceError('not_found', `Artboard "${id}" was not found.`);

export class ArtboardService {
  private artboards: ArtboardModel;
  private structure: ArtboardStructureModel;
  private comments: ArtboardCommentModel;
  private commentService: ArtboardCommentService;
  private sources: ArtboardSourceResolver;
  private files: ArtboardFileService;
  private agentId: string | null;

  constructor(
    private db: LobeChatDatabase,
    private userId: string,
    private workspaceId?: string,
    options: ArtboardServiceOptions = {},
  ) {
    this.artboards = new ArtboardModel(db, userId, workspaceId);
    this.structure = new ArtboardStructureModel(db, userId, workspaceId);
    this.comments = new ArtboardCommentModel(db, userId, workspaceId);
    this.agentId = options.context?.agentId ?? null;
    this.commentService = new ArtboardCommentService({
      agentId: this.agentId,
      comments: this.comments,
      fileHashes: async (id) =>
        new Map((await this.files.list(id)).map((file) => [file.path, file.hash])),
      requireArtboard: (id) => this.require(id),
      structure: this.structure,
    });
    this.sources =
      options.sources ??
      createArtboardSourceResolver(db, { ...options.context, userId, workspaceId });
    this.files = new ArtboardFileService({
      resolveImage: (fileRef) => this.sources.imageBytes(fileRef),
      resolveImport: (source) => this.sources.importPage(source),
      store:
        options.fileStore ??
        createFileServiceArtboardBlobStore(() => new FileService(db, userId, workspaceId)),
      usage: artboardFileUsage(new ArtboardFileModel(db, userId, workspaceId)),
    });
  }

  private async require(id: string) {
    const row = await this.artboards.findById(id);
    if (!row) throw notFound(id);
    return row;
  }

  private async content(id: string, metadata?: ArtboardRow['metadata']) {
    const [structure, openThreads, files] = await Promise.all([
      this.structure.getStructure(id),
      this.comments.listThreads(id, { unresolvedOnly: true }),
      this.files.list(id),
    ]);
    if (!structure) throw notFound(id);
    return toArtboardContent(
      structure,
      openThreads,
      new Map(files.map((file) => [file.path, file.hash])),
      metadata,
    );
  }

  private item = async (row: ArtboardRow) =>
    toArtboardItem(row, await this.content(row.id, row.metadata));

  private items = (rows: ArtboardRow[]) =>
    pMap(rows, this.item, { concurrency: ARTBOARD_SOURCE_CONCURRENCY });

  private async resolveTask(ref: string) {
    const task = await new TaskModel(this.db, this.userId, this.workspaceId).resolve(ref);
    if (!task) throw new ArtboardServiceError('not_found', `Task "${ref}" was not found.`);
    return task;
  }

  private async topicProjectId(topicId?: string | null) {
    if (!topicId) return null;
    const topic = await new TopicModel(this.db, this.userId, this.workspaceId).findById(topicId);
    return topic?.projectId ?? null;
  }

  private async contextProjectId(context: ArtboardContext) {
    if (context.taskId) {
      const task = await new TaskModel(this.db, this.userId, this.workspaceId).resolve(
        context.taskId,
      );
      if (task?.projectId) return task.projectId;
    }
    return this.topicProjectId(context.topicId);
  }

  async create(
    input: ArtboardCreateInput,
    context: ArtboardContext,
  ): Promise<ArtboardCreateResult> {
    // A board belongs to its owner and the conversation it was made in. A project
    // or task is an optional link: taken from the task asked for, else the
    // conversation's project; the task itself comes at finalize when none is given.
    const taskRef = input.taskId ?? context.taskId;
    const existingTask = taskRef ? await this.resolveTask(taskRef) : undefined;
    const projectId =
      existingTask?.projectId ?? (await this.topicProjectId(context.topicId)) ?? null;

    if (existingTask) {
      const [existing] = await this.artboards.listByTaskId(existingTask.id);
      if (existing)
        throw new ArtboardServiceError(
          'exists',
          `Task ${existingTask.identifier} already has artboard "${existing.id}". Read and update it instead.`,
          { artboardId: existing.id },
        );
    }

    const { changedIds, files, row } = await guardArtboard(() =>
      this.db.transaction(async (tx) => {
        const created = await this.artboards.withTransaction(tx).create({
          description: input.description ?? null,
          projectId,
          taskId: existingTask?.id ?? null,
          title: input.title,
          topicId: context.topicId ?? null,
        });
        // Validated before the row commits; stored after, since only then does the id exist.
        const files = await this.files.prepare(created.id, input.files ?? {});
        const changed = await applyArtboardOps(
          this.structure.withTransaction(tx),
          created,
          input.ops ?? [],
          { adoptPlaceholderPage: true },
        );
        return { changedIds: changed, files, row: created };
      }),
    );
    await this.files.apply(row.id, files);

    return {
      artboard: await this.item(row),
      changedIds,
      task: existingTask ? { id: existingTask.id, identifier: existingTask.identifier } : null,
    };
  }

  /**
   * Finalize needs a task to accept against; a board made without one gets it here.
   * Two finalizes racing on one board both create a task, but only the first link
   * sticks: the loser deletes its own task and accepts against the winner's.
   */
  private async ensureTask(row: ArtboardRow) {
    if (row.taskId) return row.taskId;
    const tasks = new TaskService(this.db, this.userId, this.workspaceId);
    const task = await tasks.createTask({
      createdByAgentId: this.agentId ?? undefined,
      instruction: row.description || row.title,
      name: row.title,
      projectId: row.projectId ?? undefined,
    });
    if (await this.artboards.setTaskIfUnset(row.id, task.id)) return task.id;

    await new TaskModel(this.db, this.userId, this.workspaceId).delete(task.id);
    const linked = (await this.require(row.id)).taskId;
    if (!linked) throw artboardConflict();
    return linked;
  }

  async update(
    id: string,
    revision: number,
    ops: ArtboardOp[],
    changes: ArtboardFileChanges = {},
  ): Promise<ArtboardWriteResult> {
    const row = await this.require(id);
    if (row.revision !== revision) throw artboardConflict();
    const files = await this.prepareFiles(row, changes);

    const { changedIds } = await guardArtboard(() =>
      this.db.transaction(async (tx) => {
        await this.artboards.withTransaction(tx).update(id, { expectedRevision: revision });
        const changed = await applyArtboardOps(this.structure.withTransaction(tx), row, ops);
        return { changedIds: changed };
      }),
    );
    const next = await this.storeFiles(id, files);
    return { artboard: await this.item(next ?? (await this.require(id))), changedIds };
  }

  async writeFiles(id: string, changes: ArtboardFileChanges) {
    const plan = await this.prepareFiles(await this.require(id), changes);
    await this.storeFiles(id, plan);
    return { files: ArtboardFileService.touched(plan) };
  }

  /** Validate file changes; a finalized journey keeps the files its boards show. */
  private async prepareFiles(row: ArtboardRow, changes: ArtboardFileChanges) {
    const plan = await this.files.prepare(row.id, changes);
    const touched = ArtboardFileService.touched(plan);
    if (row.phase === 'finalized' && touched.length) {
      const structure = await this.structure.getStructure(row.id);
      if (structure) assertJourneyFilesKept(row, structure, touched);
    }
    return plan;
  }

  /** Store the files, then move updatedAt so open boards reload (writes do not bump revision). */
  private async storeFiles(id: string, plan: ArtboardFilePlan) {
    await this.files.apply(id, plan);
    return this.artboards.touch(id);
  }

  /**
   * Record screenshots already written under ARTBOARD_SNAPSHOT_DIR. Each is fingerprinted with
   * the version of its page and of the same-artboard files the page loads, so any later change to
   * one of them marks it stale. With `versions` (read before capture) a file is fingerprinted at
   * the version the browser loaded, so one written in between already shows as stale.
   */
  async recordSnapshots(
    id: string,
    records: ArtboardSnapshotRecordInput[],
    versions?: Record<string, string>,
  ) {
    await this.require(id);
    const hashes = new Map((await this.files.list(id)).map((file) => [file.path, file.hash]));
    const entries: Record<string, ArtboardSnapshotEntry> = {};
    const takenAt = new Date().toISOString();
    const versionOf = (path: string) => (versions ? versions[path] : hashes.get(path)) ?? '';
    const textOf = async (path: string) => {
      try {
        return (await this.files.read(id, path)).content;
      } catch {
        return undefined;
      }
    };

    for (const record of records) {
      if (!isArtboardSnapshotPath(record.path) || !hashes.has(record.path))
        throw new ArtboardServiceError(
          'invalid',
          `"${record.path}" is not a written snapshot: upload it under ${ARTBOARD_SNAPSHOT_DIR} first.`,
        );
      const html = hashes.has(record.source) ? await textOf(record.source) : undefined;
      if (html === undefined)
        throw new ArtboardServiceError(
          'not_found',
          `Artboard "${id}" has no page "${record.source}".`,
        );
      const deps = new Set(extractArtboardHtmlRefs(record.source, html));
      // Stylesheets pull in their own images, fonts and further stylesheets: follow every
      // @import chain, each stylesheet once.
      const queue = [...deps].filter((dep) => dep.endsWith('.css'));
      const visited = new Set<string>();
      while (queue.length) {
        const sheet = queue.shift()!;
        if (visited.has(sheet) || !hashes.has(sheet)) continue;
        visited.add(sheet);
        const css = await textOf(sheet);
        if (!css) continue;
        for (const nested of extractArtboardCssRefs(sheet, css)) {
          deps.add(nested);
          if (nested.endsWith('.css') && !visited.has(nested)) queue.push(nested);
        }
      }
      const fingerprint: Record<string, string> = { [record.source]: versionOf(record.source) };
      for (const dep of deps) if (!isArtboardSnapshotPath(dep)) fingerprint[dep] = versionOf(dep);
      entries[artboardSnapshotKey(record.source, record.w, record.vh)] = {
        dynamic: record.dynamic,
        fingerprint,
        h: record.h,
        path: record.path,
        takenAt,
        vh: record.vh,
        w: record.w,
      };
    }

    await this.artboards.mergeSnapshots(id, entries);
    return { recorded: Object.keys(entries) };
  }

  async listFiles(id: string) {
    await this.require(id);
    return this.files.list(id);
  }

  async readFile(id: string, path: string) {
    await this.require(id);
    return this.files.read(id, path);
  }

  async prepareFileUploads(id: string, files: ArtboardFileUploadRequest[]) {
    await this.require(id);
    return this.files.prepareUploads(id, files);
  }

  async read(id: string): Promise<ArtboardReadResult> {
    return { artboard: withoutDraftPicks(await this.item(await this.require(id))) };
  }

  async get(id: string): Promise<ArtboardViewResult> {
    return {
      artboard: await this.item(await this.require(id)),
      fileBaseUrl: artboardFileBasePath(id) ?? null,
    };
  }

  async getRevision(id: string): Promise<{ revision: number; updatedAt: Date }> {
    const stamp = await this.artboards.getRevision(id);
    if (!stamp) throw notFound(id);
    return stamp;
  }

  async getByTask(taskRef: string): Promise<ArtboardItem | null> {
    const task = await this.resolveTask(taskRef);
    const [row] = await this.artboards.listByTaskId(task.id);
    return row ? this.item(row) : null;
  }

  async listByProject(projectId: string): Promise<ArtboardItem[]> {
    return this.items(await this.artboards.listByProject(projectId));
  }

  /**
   * The artboards a run can see: its project's when it has one, else the ones
   * made in its conversation, else every board the caller owns.
   */
  async list(context: ArtboardContext): Promise<ArtboardItem[]> {
    const projectId = await this.contextProjectId(context);
    if (projectId) return this.listByProject(projectId);
    if (context.topicId) return this.items(await this.artboards.listByTopic(context.topicId));
    return this.items(await this.artboards.listRecent());
  }

  /** The Docs artboard list: one page of every board the caller can reach, newest first. */
  async listRecent(limit?: number, offset?: number): Promise<ArtboardSummary[]> {
    const rows = await this.artboards.listSummaries(limit, offset);
    const published = await new WorkModel(
      this.db,
      this.userId,
      this.workspaceId,
    ).findArtboardPublishedUrls(rows.map((row) => row.id));
    return rows.map(({ createdAt: _createdAt, ...row }) => ({
      ...row,
      publishedUrl: published.get(row.id) ?? null,
    }));
  }

  private async requireRound(id: string, roundId: string) {
    await this.require(id);
    const structure = await this.structure.getStructure(id);
    if (!structure?.rounds.some((round) => round.id === roundId))
      throw new ArtboardServiceError('not_found', `Artboard "${id}" has no round ${roundId}.`);
  }

  async chooseBoard(id: string, roundId: string, boardId: string) {
    await this.requireRound(id, roundId);
    requireRowId(boardId, 'board');
    await guardArtboard(() => this.structure.chooseBoard(roundId, boardId));
    return { artboard: await this.item(await this.require(id)) };
  }

  async submitRound(id: string, roundId: string) {
    await this.requireRound(id, roundId);
    await guardArtboard(() => this.structure.submitRound(roundId));
    return { artboard: await this.item(await this.require(id)) };
  }

  async submitOpenRounds(id: string, roundIds?: string[]) {
    await this.require(id);
    const rounds = await guardArtboard(() => this.structure.submitOpenRounds(id, roundIds));
    return { artboard: await this.item(await this.require(id)), submitted: rounds.length };
  }

  listComments = (id: string) => this.commentService.list(id);

  countUndeliveredComments = (id: string) => this.commentService.countUndelivered(id);

  takeUndeliveredComments = (id: string) => this.commentService.takeUndelivered(id);

  async unreadCommentNotices(topicId: string) {
    const rows = await this.artboards.listByTopic(topicId);
    const notices = await pMap(
      rows,
      async ({ id, title }) => ({
        id,
        threads: await this.commentService.countUndelivered(id),
        title,
      }),
      { concurrency: ARTBOARD_SOURCE_CONCURRENCY },
    );
    return notices.filter((notice) => notice.threads > 0);
  }

  addComment = (id: string, input: ArtboardCommentInput) =>
    this.commentService.open(id, input, null);

  askQuestion = (id: string, input: ArtboardQuestionInput) => this.commentService.ask(id, input);

  replyComment = (commentId: string, input: { clientId?: string; content: string }) =>
    this.commentService.reply(commentId, input);

  resolveComment = (commentId: string) => this.commentService.settle(commentId, true);

  reopenComment = (commentId: string) => this.commentService.settle(commentId, false);

  async finalize(id: string, revision: number): Promise<ArtboardFinalizeResult> {
    const row = await this.require(id);
    if (row.phase === 'finalized' && row.acceptanceId)
      return { acceptanceId: row.acceptanceId, artboard: await this.item(row) };
    if (row.revision !== revision) throw artboardConflict();

    const content = await this.content(id);
    const issues = checkFinalizeReadiness(content);
    if (issues.length)
      throw new ArtboardServiceError('finalize_blocked', 'The board is not ready to finalize.', {
        issues,
      });
    const taskId = await this.ensureTask(row);

    const next = await guardArtboard(() =>
      this.db.transaction(async (tx) => {
        const txDb = tx as unknown as LobeChatDatabase;
        const acceptance = await new AcceptanceModel(
          txDb,
          this.userId,
          this.workspaceId,
        ).ensureForSubject('task', taskId, {
          metadata: { title: row.title },
          projectId: row.projectId,
          requirement: row.title,
        });
        const flow = buildJourneyFlow(content, randomUUID);
        await new AcceptanceFlowModel(txDb, acceptance.userId).publish(
          acceptance.id,
          flow.definition,
        );

        const structure = this.structure.withTransaction(tx);
        for (const [boardId, acceptanceFlowNodeId] of Object.entries(flow.boardNodeIds))
          await structure.updateBoard(boardId, { acceptanceFlowNodeId });
        for (const [edgeId, acceptanceFlowEdgeId] of Object.entries(flow.edgeFlowIds))
          await structure.updateEdge(edgeId, { acceptanceFlowEdgeId });

        const updated = await this.artboards.withTransaction(tx).update(id, {
          acceptanceId: acceptance.id,
          expectedRevision: revision,
          phase: 'finalized',
        });
        await new WorkModel(txDb, this.userId, this.workspaceId).registerArtboard({
          artboardId: id,
          changeType: 'updated',
          description: describeArtboard(content),
          projectId: updated.projectId,
          title: updated.title,
          toolIdentifier: ARTBOARD_TOOL_IDENTIFIER,
          toolName: 'finalizeArtboard',
        });
        return updated;
      }),
    );
    return { acceptanceId: next.acceptanceId!, artboard: await this.item(next) };
  }
}

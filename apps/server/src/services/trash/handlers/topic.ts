import { resolveOwnedWorktrees } from '@lobechat/types';

import { serverDBEnv } from '@/config/db';
import { AgentModel } from '@/database/models/agent';
import { FileModel } from '@/database/models/file';
import { TopicModel } from '@/database/models/topic';
import type { TrashRegisterEntry } from '@/database/models/trash';
import { FileDeletionRepository } from '@/database/repositories/fileDeletion';
import type { FileItem, TopicItem } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import {
  type TrashCascade,
  type TrashHandler,
  type TrashHandlerContext,
  TrashPurgeBlockedError,
  TrashRestoreError,
} from './types';

export const topicEntry = (topic: TopicItem, removeFiles?: boolean): TrashRegisterEntry => ({
  meta: removeFiles ? { removeFiles: true } : undefined,
  projectId: topic.projectId,
  resourceId: topic.id,
  resourceType: 'topic',
  title: topic.title,
});

/**
 * Every stamped topic becomes its own root (a bulk "clear topics" is N
 * restorable rows, the same way a multi-select delete in a file manager is).
 * Messages / threads under it are hidden by the parent and hard-cascade at
 * purge time.
 */
export const topicCascades = (topics: TopicItem[], removeFiles?: boolean): TrashCascade[] =>
  topics.map((topic) => ({ children: [], root: topicEntry(topic, removeFiles) }));

/**
 * How long a cleanup waiting on an offline device holds its topic in the
 * recycle bin. Long enough for a machine that is merely off; a device that
 * never returns must not keep the topic forever.
 */
export const PENDING_WORKTREE_PURGE_HOLD_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether any of these topics still has a worktree cleanup waiting on its device. */
export const hasWaitingWorktreeCleanup = (
  rows: { metadata?: Parameters<typeof resolveOwnedWorktrees>[0] }[],
  now = Date.now(),
) =>
  rows.some((row) =>
    resolveOwnedWorktrees(row.metadata).some(
      (entry) =>
        (entry.cleanup?.state === 'pending' || entry.cleanup?.state === 'running') &&
        now - new Date(entry.cleanup.at).getTime() < PENDING_WORKTREE_PURGE_HOLD_MS,
    ),
  );

export const WORKTREE_CLEANUP_WAITING_MESSAGE =
  'The worktree cleanup is waiting for its device to connect';

/**
 * The cleanup of the worktree the app created for a topic lives only in the
 * topic's metadata. Purging the topic while that cleanup still waits on its
 * device would leave the folder untracked for good, so the purge waits for it
 * (the root stays in the bin and the next purge or sweep retries).
 */
const assertNoPendingWorktreeCleanup = async (topicModel: TopicModel, topicId: string) => {
  if (hasWaitingWorktreeCleanup(await topicModel.findOwnedWorktreeTopics([topicId])))
    throw new TrashPurgeBlockedError(WORKTREE_CLEANUP_WAITING_MESSAGE);
};

export const topicHandler: TrashHandler = {
  purge: async (ctx, root) => {
    const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId);
    await assertNoPendingWorktreeCleanup(topicModel, root.resourceId);

    const removedFiles = await ctx.db.transaction(async (tx): Promise<FileItem[]> => {
      const db = tx as unknown as LobeChatDatabase;
      const fileModel = new FileModel(db, ctx.userId, ctx.workspaceId);
      const fileDeletion = new FileDeletionRepository(db, ctx.userId, ctx.workspaceId);

      // `removeFiles` was requested at delete time: collect the attachments only
      // this topic still references (same reference-safe set the hard delete
      // used). Computed now, not at trash time, so a file that got attached
      // elsewhere meanwhile is kept — and before the delete, because the lookup
      // joins the messages the delete cascades away. Tool-result images belong
      // to their messages, so they are collected regardless.
      const fileIds = root.meta?.removeFiles
        ? await fileModel.findDeletableFilesByTopicId(root.resourceId)
        : [];
      const toolResultFileIds = await fileDeletion.findToolResultImageFileIds({
        topicIds: [root.resourceId],
      });

      const purged = await new TopicModel(db, ctx.userId, ctx.workspaceId).purge([root.resourceId]);
      // Nothing deleted means the topic was restored in the meantime: leave its
      // attachments alone too.
      if (purged.length === 0) return [];

      const attachments = await fileDeletion.deleteMany(fileIds, serverDBEnv.REMOVE_GLOBAL_FILE);
      const toolResultFiles = await fileDeletion.deleteUnreferencedToolResultFiles(
        toolResultFileIds,
        serverDBEnv.REMOVE_GLOBAL_FILE,
      );
      return [...attachments, ...toolResultFiles];
    });

    if (removedFiles.length > 0) {
      await ctx.fileService.deleteFiles(removedFiles.map((file) => file.url));
    }
  },
  restore: async (ctx: TrashHandlerContext, root) => {
    const topicModel = new TopicModel(ctx.db, ctx.userId, ctx.workspaceId);
    const [topic] = await topicModel.findTrashedByIds([root.resourceId]);
    if (!topic) throw new TrashRestoreError('notFound');

    // A topic that hangs off an agent sitting in the bin — directly, or only
    // through a legacy session shell — would come back into an invisible
    // container: restore the agent first.
    const agentModel = new AgentModel(ctx.db, ctx.userId, ctx.workspaceId);
    if (await agentModel.hasTrashedOwner(topic)) throw new TrashRestoreError('parentTrashed');

    // The row can be purged between the read above and this write (an expiry
    // sweep or another request). Only a row this update actually brought back
    // counts; otherwise the registry entry must not be dropped as "restored".
    const restored = await topicModel.restore([root.resourceId]);
    if (restored.length === 0) throw new TrashRestoreError('notFound');
  },
  type: 'topic',
};

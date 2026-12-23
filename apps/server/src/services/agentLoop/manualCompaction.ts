import { Code, ConnectError } from '@connectrpc/connect';
import { CompressionRepository } from '@lobechat/database';
import { chainCompressContext } from '@lobechat/prompts';
import type { LoopCompactionInput } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';

import { messages, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/loopBranch';

import { MessageService } from '../message';
import { messageMarks, readLinks, settledRows, SummaryTransport } from './compaction';
import { fileUrls, readHistoryRows } from './historyRows';
import { planServices } from './planServices';
import type { SpineSource } from './spineRows';
import type { Scope } from './state';

export function staleSelection(): never {
  throw new ConnectError('Context changed, refresh the preview', Code.Aborted);
}

/**
 * Fold the selected branch into one summary, the way `/compact` does in a
 * legacy topic. Nothing is written until the model has answered.
 *
 * `beforeMessageId` keeps that request and everything after it, so a failed
 * turn can be sent again over a shorter history.
 */
export async function compactBranch(
  db: LobeChatDatabase,
  caller: Scope,
  input: LoopCompactionInput,
  turn: SpineSource,
  head: string,
  recheck: (db: LobeChatDatabase) => Promise<void>,
  signal?: AbortSignal,
) {
  const { beforeMessageId, model, provider, threadId, topicId } = input;
  const { userId } = caller;
  const workspaceId = caller.workspaceId ?? undefined;
  const { messageModel } = planServices({ db, userId, workspaceId }, false);
  let rows = await readHistoryRows(
    turn,
    { messageModel, resolveUrl: fileUrls(db, userId, workspaceId) },
    head,
  );
  if (beforeMessageId) {
    const boundary = rows.findIndex((row) => row.id === beforeMessageId && row.role === 'user');
    if (boundary < 0) staleSelection();
    rows = rows.slice(0, boundary);
  }
  // A thread shows the messages it branched from. They belong to the main topic.
  rows = rows.filter((row) => (row.threadId ?? null) === (threadId ?? null));
  const ids = rows.flatMap((row) => (row.role === 'compressedGroup' ? [] : [row.id]));
  const links = await readLinks(turn, inArray(messages.id, ids));
  const selected = settledRows(rows, new Map(links.map((link) => [link.id, link])));
  const messageIds = selected.flatMap((row) => (row.role === 'compressedGroup' ? [] : [row.id]));
  if (!messageIds.length) return false;
  const options = {
    agentId: input.agentId,
    sourceGroupIds: selected.flatMap((row) => (row.role === 'compressedGroup' ? [row.id] : [])),
    threadId,
    topicId,
  };

  const service = new MessageService(db, userId, workspaceId);
  const marks = await messageMarks(db, messageIds);
  const { existingSummary, messagesToSummarize, metadata, sourceGroupIds } =
    await service.prepareCompression(topicId, messageIds, options);
  const { messages: prompt } = chainCompressContext(messagesToSummarize, existingSummary, {
    hasKeptRecentHistory: !!beforeMessageId,
  });
  const { content } = await new SummaryTransport(db, {
    billingAgentId: input.agentId,
    model,
    operationId: 'compact-' + topicId,
    stepIndex: 0,
    topicId,
    userId,
    workspaceId,
  }).stream({ messages: prompt!, model, provider, stream: true }, undefined, signal);
  signal?.throwIfAborted();
  if (!content.trim()) throw new ConnectError('The summary is empty', Code.Unavailable);
  await service.recheckCompression(topicId, messageIds, metadata.withheldDocumentReads, options);

  await db.transaction(async (tx) => {
    const locked = tx as unknown as LobeChatDatabase;
    const [topic] = await tx
      .select({ id: topics.id })
      .from(topics)
      .where(eq(topics.id, topicId))
      .for('update');
    const branch = topic && (await branchHead(locked, caller, topicId, threadId, true));
    if (branch === undefined || branch?.activeTurnId) staleSelection();
    await recheck(locked);
    if ((await messageMarks(locked, messageIds, true)) !== marks) staleSelection();
    signal?.throwIfAborted();
    const repository = new CompressionRepository(locked, userId, workspaceId);
    const group = { content, sourceGroupIds, threadId, topicId };
    const groupId = await repository.createCompressionGroup({ ...group, messageIds, metadata });
    await repository.finalizeCompressionGroup({ ...group, groupId });
  });
  return true;
}

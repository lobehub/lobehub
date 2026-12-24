import type { LoopOpenCall, LoopThreadOperation, LoopViewSnapshot } from '@lobechat/types';
import { and, desc, eq, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/loopBranch';
import { notTrashed } from '@/database/utils/softDelete';

import { type HostOperation, isEnded } from '../host/operation';
import { acceptedTurn } from '../start/launch';
import { findTurn, openTurn, type TurnCaller, visitorOf } from './access';
import type { TurnServices } from './services';

type Services = Pick<TurnServices, 'db' | 'view'>;

/** `GetViewResponse.view_json`. A turn that waits only has the first four. */
export interface TurnView {
  attemptId?: string;
  generation?: number;
  historyRev?: number;
  messageId: string;
  model?: string | null;
  openCalls?: LoopOpenCall[];
  provider?: string | null;
  status: 'running' | 'waiting';
  stepIndex: number;
  text?: string;
}

/** What Go knows of a turn. Undefined without a record of it. */
export async function readView(
  view: TurnServices['view'],
  turnId: string,
  visibility: 'owner' | 'visitor' = 'owner',
) {
  const found = await view({ turnId, visibility });
  if (!found.found) return;
  const live: Partial<TurnView> = found.viewJson ? JSON.parse(found.viewJson) : {};
  return { ...live, epoch: Number(found.epoch), viewSeq: Number(found.viewSeq) };
}

/** The newest answer Go stored. It writes no text before an answer is complete. */
async function storedAnswer(db: LobeChatDatabase, { id, topicId, userId }: HostOperation) {
  if (!topicId) return;
  const [answer] = await db
    .select({ id: messages.id, text: messages.content })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        eq(messages.role, 'assistant'),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(1);
  return answer;
}

/** What somebody who watches a turn has to know when they join, or lost track. */
export async function turnSnapshot(
  { db, view }: Services,
  caller: TurnCaller,
  turnId: string,
): Promise<LoopViewSnapshot> {
  const { scope } = await openTurn(db, turnId, caller);
  const owner = scope === 'owner';
  const live = await readView(view, turnId, owner ? 'owner' : 'visitor');
  // Read last: a turn is stored as ended, or as waiting, before it is shown so.
  const operation = await findTurn(db, turnId);
  const accepted = acceptedTurn(operation);
  const ended = isEnded(operation);
  const running = !ended && live?.status === 'running';
  const answer = running && live.messageId ? undefined : await storedAnswer(db, operation);
  return {
    ...(owner && {
      attemptId: live?.attemptId || undefined,
      model: live?.model ?? operation.model ?? undefined,
      provider: live?.provider ?? operation.provider ?? undefined,
    }),
    epoch: live?.epoch ?? accepted?.epoch ?? 0,
    generation: live?.generation ?? accepted?.generation ?? 0,
    historyRev: live?.historyRev ?? accepted?.historyRev ?? 0,
    messageId: (running && live.messageId) || answer?.id || accepted?.assistantMessageId || '',
    openCalls: owner && !ended ? (live?.openCalls ?? []) : [],
    operationId: turnId,
    scope,
    status: running ? 'running' : operation.status,
    text: (running ? live.text : answer?.text) ?? '',
    turnId,
    viewSeq: live?.viewSeq ?? 0,
  };
}

/**
 * The turn that runs in a thread. The topic only names the one of its main
 * branch, and both may run at the same time.
 */
export async function threadTurn(
  db: LobeChatDatabase,
  caller: TurnCaller,
  { threadId, topicId }: { threadId: string; topicId: string },
): Promise<{ marker: LoopThreadOperation; scope: 'owner' | 'workspace' } | undefined> {
  const head = await branchHead(db, caller, topicId, threadId);
  if (!head?.activeTurnId) return;
  const operation = await findTurn(db, head.activeTurnId).catch(() => undefined);
  if (
    !operation?.agentId ||
    operation.topicId !== topicId ||
    operation.threadId !== threadId ||
    operation.parentOperationId ||
    isEnded(operation) ||
    visitorOf(operation)
  )
    return;
  const { scope } = await openTurn(db, operation.id, caller);
  const { assistantMessageId = '', generation = 0 } = acceptedTurn(operation) ?? {};
  return {
    marker: {
      agentId: operation.agentId,
      assistantMessageId,
      engine: 'go-v1',
      generation,
      heteroType: null,
      operationId: operation.id,
      scope: operation.appContext?.scope ?? 'thread',
      startedAt: (operation.startedAt ?? operation.createdAt).toISOString(),
      threadId,
      topicId,
      turnId: operation.id,
    },
    scope,
  };
}

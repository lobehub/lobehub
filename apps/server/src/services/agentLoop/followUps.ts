import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { LH_COMMAND_TOOL_IDENTIFIERS } from '@lobechat/context-engine';
import { channelRunMetadata, RequestTrigger } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { link } from '@/database/models/agentTurn/messageLinks';
import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import {
  type AdoptFollowUpsRequest,
  AdoptFollowUpsResponseSchema,
} from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { ModelMessageSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import { buildUserTurnMetadata } from '../aiAgent/pipeline/userTurnMetadata';
import { followUpsSentAt, resolveUserSentAt } from '../aiAgent/sentAt';
import {
  checkFollowUpAccess,
  drainOwnFollowUps,
  mergeQueuedFollowUps,
  type QueuedFollowUp,
  queuedUserMessageId,
  takeSameSenderFollowUps,
} from '../aiAgent/steerQueue';
import { canJoinTurn } from '../aiAgent/steerQueue/eligibility';
import {
  createFollowUpModeResolver,
  entryFollowUpMode,
  takeLeadingSteers,
} from '../aiAgent/steerQueue/entryFollowUpMode';
import { unwrittenFollowUps } from '../aiAgent/steerQueue/written';
import { composerContent } from './composerContent';
import { renderFollowUp } from './environment';
import { frozenIntervention } from './intervention';
import { assertEpoch, fenced, type LockedTurn, revoked, sha256 } from './state';
import {
  assertStillAuthorized,
  readPlanBundle,
  readTurn,
  withLockedTurn,
  writeState,
} from './transaction';

function conversation({ row, state }: LockedTurn): SteerQueueScope | undefined {
  if (!row.topicId || state.agentShare) return;
  return { topicId: row.topicId, threadId: row.threadId, userId: row.userId };
}

function adoptionId(request: AdoptFollowUpsRequest) {
  // Epoch fences the writer. A new owner must replay the *same* receipt.
  return (
    'adopt:' +
    sha256(JSON.stringify([request.turnId, request.iterationNo, String(request.seenSeq)]))
  );
}

type Adopted = {
  content: string | null;
  entryIds: string[];
  id: string;
  metadata: unknown;
  parentId: string | null;
};

async function replay(
  turn: LockedTurn,
  scope: SteerQueueScope,
  adoption: string,
): Promise<Adopted[]> {
  const anchor = sql`${messages.metadata}->'loopLink'`;
  return turn.db
    .select({
      content: messages.content,
      entryIds: sql<string[]>`${anchor}->'queuedEntryIds'`,
      id: messages.id,
      metadata: messages.metadata,
      parentId: messages.parentId,
    })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, scope.topicId),
        eq(messages.userId, scope.userId),
        scope.threadId ? eq(messages.threadId, scope.threadId) : isNull(messages.threadId),
        eq(messages.role, 'user'),
        sql`${anchor}->>'turnId' = ${turn.row.id} and ${anchor}->>'adoption' = ${adoption}`,
      ),
    )
    .orderBy(sql`(${anchor}->>'position')::int`);
}

/** Retry a parent dispatch that may have lost its acknowledgement even
 * though its child has already adopted the instruction and finished. */
export async function childInstructionWritten(turn: LockedTurn, entryId: string) {
  const scope = conversation(turn);
  if (!scope) return false;
  const [written] = await turn.db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.topicId, scope.topicId),
        eq(messages.userId, scope.userId),
        scope.threadId ? eq(messages.threadId, scope.threadId) : isNull(messages.threadId),
        eq(messages.role, 'user'),
        sql`${messages.metadata}->'loopLink'->>'turnId' = ${turn.row.id}`,
        sql`jsonb_exists(${messages.metadata}->'loopLink'->'queuedEntryIds',${entryId})`,
      ),
    )
    .limit(1);
  return !!written;
}

async function writeJoined(
  turn: LockedTurn,
  scope: SteerQueueScope,
  request: AdoptFollowUpsRequest,
  adoption: string,
  entries: QueuedFollowUp[],
  canRunLhCommand: boolean,
) {
  const { row, db, state } = turn;
  const ctx = { db, userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const adopted: Adopted[] = [];
  let parentId = state.tailMessageId ?? row.appContext?.sourceMessageId ?? null;
  let remaining = entries;
  while (remaining.length) {
    const { agentSender, taken, rest } = takeSameSenderFollowUps(remaining);
    remaining = rest;
    const merged = mergeQueuedFollowUps(taken);
    if ((await checkFollowUpAccess(ctx, merged, scope)) === 'denied') continue;
    if (agentSender) {
      const recorded = await new AgentOperationModel(db, row.userId, ctx.workspaceId).mergeMetadata(
        row.id,
        channelRunMetadata({ requesterAuthored: false }),
      );
      if (!recorded) fenced();
    }
    const id = queuedUserMessageId(row.userId, taken, { ...merged, clientIds: undefined });
    const entryIds = taken.map((entry) => entry.id);
    const metadata = {
      ...buildUserTurnMetadata({
        agentSender,
        sentAt: await resolveUserSentAt(db, row.userId, followUpsSentAt(taken)),
        steer: true,
        trigger: merged.trigger ?? RequestTrigger.Chat,
      }),
      loopLink: {
        ...link({ iterationNo: request.iterationNo, logicalId: id, turnId: row.id }),
        adoption,
        ...(agentSender && { canRunLhCommand }),
        position: adopted.length,
        queuedEntryIds: entryIds,
      },
    };
    await db.insert(messages).values({
      agentId: row.agentId,
      content: merged.prompt,
      editorData: merged.userMessage?.editorData,
      groupId: row.chatGroupId,
      id,
      metadata,
      parentId,
      role: 'user',
      threadId: row.threadId,
      topicId: scope.topicId,
      userId: row.userId,
      workspaceId: row.workspaceId,
    });
    adopted.push({ content: merged.prompt, entryIds, id, metadata, parentId });
    parentId = id;
  }
  return adopted;
}

async function adopt(
  turn: LockedTurn,
  scope: SteerQueueScope,
  request: AdoptFollowUpsRequest,
  adoption: string,
) {
  const { db, row, state } = turn;
  const prior = await replay(turn, scope, adoption);
  if (prior.length) {
    // Repair a lost checkpoint only if no newer progress has advanced the tail.
    if (!state.tailMessageId || state.tailMessageId === prior[0].parentId)
      await writeState(turn, {
        ...state,
        todoCallStreak: undefined,
        tailMessageId: prior.at(-1)!.id,
      });
    return {
      confirmed: prior.flatMap((message) => message.entryIds),
      interrupt: false,
      joined: prior,
    };
  }
  const ctx = { db, userId: row.userId, workspaceId: row.workspaceId ?? undefined };
  const batch = await drainOwnFollowUps(ctx, scope, row.id, { drainId: adoption });
  const entries = await unwrittenFollowUps(db, scope, batch.entries);
  if (!entries.length) return { confirmed: [], interrupt: false, joined: [] };
  const { plan, sources } = await readPlanBundle(turn);
  const settings = {
    ...sources?.followUpSettings,
    agentId: row.agentId,
    deviceId: sources?.deviceId,
    userInterventionConfig: frozenIntervention(plan),
  };
  const resolveMode = createFollowUpModeResolver(db, row.userId);
  const joining = await takeLeadingSteers(
    entries,
    resolveMode,
    (entry) => canJoinTurn(entry, settings),
    (entry) => !!entry.subAgentSteer,
  );
  const held = entries.slice(joining.length);
  if (held.length)
    await redisService.steerQueue.settle(
      scope,
      adoption,
      held.map((entry) => entry.id),
      // They still wait for this turn. A stop must not hand them to the next.
      row.id,
    );
  // An incompatible steer at the head ends this turn normally. Queue mode
  // and everything behind it must wait, without stopping generation.
  const interrupt =
    !joining.length &&
    !held[0].joinOnly &&
    (await resolveMode(entryFollowUpMode(held[0]))) === 'steer';
  const canRunLhCommand = plan.tools.some((tool) =>
    LH_COMMAND_TOOL_IDENTIFIERS.includes(tool.namespace),
  );
  const joined = await writeJoined(turn, scope, request, adoption, joining, canRunLhCommand);
  if (joined.length)
    await writeState(turn, {
      ...state,
      todoCallStreak: undefined,
      tailMessageId: joined.at(-1)!.id,
    });
  return { confirmed: joining.map((entry) => entry.id), interrupt, joined };
}

export async function adoptFollowUps(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  request: AdoptFollowUpsRequest,
) {
  const adoption = adoptionId(request);
  const result = await withLockedTurn(db, deployment, request.turnId, async (turn) => {
    assertEpoch(turn.state, request.epoch);
    if (request.seenSeq > BigInt(turn.state.acceptedSeq)) fenced();
    const scope = conversation(turn);
    if (!scope || turn.state.external || turn.state.stopRequested) return;
    try {
      await assertStillAuthorized(turn);
    } catch (error) {
      if (!(error instanceof ConnectError && error.code === Code.PermissionDenied)) throw error;
      const batch = await drainOwnFollowUps(
        {
          db: turn.db,
          userId: scope.userId,
          workspaceId: turn.row.workspaceId ?? undefined,
        },
        scope,
        turn.row.id,
        { drainId: adoption },
      );
      await redisService.steerQueue.settle(scope, batch.drainId);
      revoked();
    }
    return { ...(await adopt(turn, scope, request, adoption)), scope };
  });
  if (!result) return create(AdoptFollowUpsResponseSchema);
  // PostgreSQL is committed before Redis forgets anything. Re-reading a
  // committed message is safe even after a lease expired or the epoch changed.
  if (result.confirmed.length)
    await redisService.steerQueue.confirmWritten(result.scope, result.confirmed);
  const content = composerContent(result.scope.userId);
  const projected = await Promise.all(
    result.joined.map(async (item) => {
      return create(ModelMessageSchema, {
        content: await renderFollowUp(
          item.id,
          await content(item.content ?? '', item.metadata),
          item.metadata,
        ),
        id: item.id,
        parentId: item.parentId ?? '',
        role: 'user',
      });
    }),
  );
  return create(AdoptFollowUpsResponseSchema, { interrupt: result.interrupt, messages: projected });
}

/** Called by the sealed turn's durable completion job. This must never
 * resurrect stopped/failed work, or start a Channel/child's join-only send. */
export async function drainFollowUps(db: LobeChatDatabase, turnId: string) {
  const turn = await readTurn(db, requireLoopDeployment(), turnId);
  const { row, state } = turn;
  if (state.phase !== 'committed') return;
  if (state.external) {
    const { releaseHeteroSteers } = await import('../aiAgent/steerQueue/hetero');
    await releaseHeteroSteers(turnId);
  }
  const scope = conversation(turn);
  if (!scope || state.accessRevoked || state.stopRequested || state.child || row.status !== 'done')
    return;
  const { AiAgentService } = await import('../aiAgent');
  return new AiAgentService(db, row.userId, {
    workspaceId: row.workspaceId ?? undefined,
  }).startQueuedFollowUp({ operationId: turnId, scope });
}

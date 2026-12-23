import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';

import { recomputeTopicUsage } from '@/database/models/topicUsage';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { RegisterRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import {
  type SaveProgressRequest,
  SaveProgressResponseSchema,
} from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { prepareRegistration } from './actions';
import { records } from './execution';
import { type Aggregate, modelRequests } from './execution/modelRequests';
import type { Executed } from './execution/toolRequests';
import { FileVersionBatch } from './fileVersion';
import { ensureAssistant, saveAssistant } from './history';
import { closeIfRevoked } from './outcome';
import { assertEpoch, conflict, fenced, invalid, type LockedTurn, revoked } from './state';
import { readPlan, withLockedBranch, withLockedTurn, writeState } from './transaction';

const heartbeatInterval = 90_000;
async function progress(turn: LockedTurn, input: SaveProgressRequest) {
  const { db, row } = turn;
  const { run, contextJson } = input;
  if (!run) return;
  if (
    !row.topicId ||
    !run.attemptId ||
    !run.response ||
    !run.iterationNo ||
    contextJson.length > 64 * 1024
  )
    invalid();
  const store = records(db, row.id);
  const [[attempt], total, executed, plan] = await Promise.all([
    modelRequests(db, row.id, [run.attemptId]),
    store.get<Aggregate>('context', 'usage'),
    store.get<Executed>('context', 'executed'),
    readPlan(turn),
  ]);
  if (
    !attempt ||
    attempt.status === 'dispatched' ||
    attempt.requestKey !== (run.requestKey || attempt.requestKey)
  )
    fenced();
  const evidence = {
    attempts: new Map([[run.attemptId, attempt]]),
    usage: attempt.usage ?? undefined,
    needsReconciliation: false,
  };
  const id = await saveAssistant(turn, run, plan, evidence);
  const now = new Date();
  const usage = total?.data;
  await db
    .update(agentOperations)
    .set({
      updatedAt: now,
      llmCalls: usage?.calls,
      totalCost: usage?.cost,
      totalTokens: usage?.tokens,
      totalInputTokens: usage?.input,
      totalOutputTokens: usage?.output,
      stepCount: run.iterationNo + (executed?.data.batches ?? 0),
    })
    .where(eq(agentOperations.id, row.id));
  await recomputeTopicUsage(
    db as unknown as Transaction,
    row.userId,
    row.topicId,
    row.workspaceId ?? undefined,
    {},
  );
  await writeState(turn, {
    ...turn.state,
    lastHeartbeatMs: now.getTime(),
    contextJson: contextJson || turn.state.contextJson,
  });
  return id;
}

export async function saveProgress(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  input: SaveProgressRequest,
) {
  const {
    turnId,
    epoch,
    historyRev,
    heartbeat,
    placeholderIteration,
    proposals,
    registrationId,
    versions,
    run,
  } = input;
  // An answer adds to the usage of its topic.
  const locked = run ? withLockedBranch : withLockedTurn;
  const enter = (files: FileVersionBatch) =>
    locked(db, deployment, turnId, async (turn) => {
      const { state, row } = turn;
      assertEpoch(state, epoch);
      if (row.status !== 'running') fenced();
      if (historyRev !== BigInt(state.historyRev)) conflict(state, 'HISTORY_CHANGED');
      // The worker drops the turn on this answer, so finish it here.
      if (await closeIfRevoked(turn)) return 'revoked' as const;
      if (heartbeat) {
        if (placeholderIteration || proposals.length || run) invalid();
        const now = new Date();
        if (
          now.getTime() - (state.lastHeartbeatMs ?? row.updatedAt.getTime()) >=
          heartbeatInterval
        ) {
          await turn.db
            .update(agentOperations)
            .set({ updatedAt: now })
            .where(eq(agentOperations.id, row.id));
          await writeState(turn, { ...state, lastHeartbeatMs: now.getTime() });
        }
        return create(SaveProgressResponseSchema, { historyRev });
      }
      if (placeholderIteration) {
        if (run || proposals.length || state.external || state.stopRequested) invalid();
        const messageId = await ensureAssistant(turn, placeholderIteration);
        return create(SaveProgressResponseSchema, { historyRev, messageId });
      }
      if (!proposals.length && !run) invalid();
      if (!run && !state.external) invalid();
      if (proposals.length) {
        if (
          run &&
          proposals.some(
            (p) =>
              p.attemptId !== run.attemptId ||
              p.iterationNo !== run.iterationNo ||
              !run.response?.toolCalls.some((c) => c.id === p.call?.id && c.name === p.call.name),
          )
        )
          fenced();
        let messageId: string | undefined;
        const registered = await prepareRegistration(
          turn,
          create(RegisterRequestSchema, { turnId, epoch, proposals, versions, registrationId }),
          files,
          async () => {
            messageId = await progress(turn, input);
          },
        );
        if (!registered) return;
        return create(SaveProgressResponseSchema, {
          historyRev,
          actions: registered.actions,
          messageId,
        });
      }
      return create(SaveProgressResponseSchema, {
        historyRev,
        messageId: await progress(turn, input),
      });
    });
  const files = new FileVersionBatch();
  const result = (await enter(files)) ?? (await enter(await files.read(deployment)));
  if (!result || result === 'revoked') revoked();
  return result;
}

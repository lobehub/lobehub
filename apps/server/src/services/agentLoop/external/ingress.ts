import { ConnectError } from '@connectrpc/connect';
import { and, eq } from 'drizzle-orm';

import { dispatchKey, toolRequests as actions } from '@/database/models/agentTurn/toolRequests';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { makeReceipt, record } from '../actions';
import { asAction, lockAction } from '../actionState';
import { change } from '../controlReceipt';
import { scheduleCommand } from '../inbox';
import { fenced, invalid, type LockedTurn, reused, revoked, type Scope } from '../state';
import { assertStillAuthorized, controlledTurn, withLockedTurn, writeState } from '../transaction';
import { delegatedCallId } from './plan';
import { projectExternal } from './projection';
import { type ExternalFinishReason, externalHead, terminalPayload } from './terminal';
import { scheduleUsage, type UsageDelivery } from './usage';
import { type ExternalInput, type PreparedEvent, prepareEvents } from './wire';

type Ack = {
  sourceSeq: number;
  topicId?: string;
  finishReason?: ExternalFinishReason;
  stopRequested?: boolean;
  resyncSnapshots?: string[];
  retryFrom?: number;
  eventId?: string;
};
async function ingest(
  turn: LockedTurn,
  actor: Scope,
  body: ExternalInput,
  slice: PreparedEvent[],
  deliveries: UsageDelivery[],
): Promise<Ack> {
  const { db, state, row } = turn;
  if (
    !state.external ||
    state.external.deviceId !== body.deviceId ||
    row.userId !== actor.userId ||
    (row.workspaceId ?? null) !== (actor.workspaceId ?? null)
  )
    revoked();
  await assertStillAuthorized(turn);
  const head = await externalHead(turn);
  if (head.sessionId !== body.sessionId || head.deviceId !== body.deviceId) revoked();
  const [grant] = await db
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        eq(actions.ownerTurn, row.id),
        eq(actions.dispatchKey, dispatchKey(body.dispatchId)),
        eq(actions.dispatchId, body.dispatchId),
      ),
    );
  if (!grant) revoked();
  const stored = await lockAction(turn, grant.id);
  const { proposal } = asAction(stored);
  if (
    !stored.dispatchedAt ||
    stored.executor !== 'device' ||
    proposal?.call?.id !== delegatedCallId(row.id) ||
    proposal.target !== body.deviceId ||
    Buffer.from(proposal.argsDigest).toString('hex') !== body.argsDigest
  )
    revoked();
  if (
    head.producerId &&
    (head.producerId !== body.producerId || head.dispatchId !== body.dispatchId)
  )
    reused();
  const sourceSeq = head.committedSeq;
  const ack = {
    sourceSeq,
    finishReason: head.finishReason ?? undefined,
    stopRequested:
      !!state.stopRequested ||
      state.phase === 'committed' ||
      stored.deadline.getTime() <= Date.now(),
  };
  if (body.mode === 'claim') {
    if (!head.producerId) {
      if (stored.status !== 'claimed' || ack.stopRequested) fenced();
      await writeState(turn, {
        ...state,
        external: { ...head, producerId: body.producerId, dispatchId: body.dispatchId },
      });
    }
    return { ...ack, topicId: row.topicId ?? undefined };
  }
  if (!head.producerId) revoked();
  if (body.mode === 'probe') return ack;
  if (body.mode === 'batch') {
    if (ack.stopRequested && !head.finishReason) return ack;
    if (!head.finishReason && stored.status !== 'claimed') fenced();
    return projectExternal(turn, head, slice, deliveries);
  }
  if (head.finishReason) {
    if (head.finishReason !== body.finishReason || sourceSeq !== body.sourceSeq) reused();
    return ack;
  }
  if (body.sourceSeq !== sourceSeq) return { sourceSeq, retryFrom: sourceSeq + 1 };
  if (body.finishReason === 'stop' && !sourceSeq) invalid();
  if (
    stored.status !== 'claimed' ||
    state.phase === 'committed' ||
    (ack.stopRequested && body.finishReason !== 'interrupted')
  )
    fenced();
  const { sessionId, finishReason, dispatchId } = body;
  await writeState(turn, { ...state, external: { ...head, finishReason } });
  // The device may lose its gateway connection after committing the final
  // HTTP batch. Write the receipt here too. A later socket delivery converges
  // on the same canonical status + digest without opening a second turn.
  const result = terminalPayload(sessionId, sourceSeq, finishReason);
  const accepted = await record(
    turn,
    stored,
    makeReceipt(
      stored.id,
      dispatchId,
      'external:' + dispatchId,
      result.success ? 'completed' : 'failed',
      JSON.stringify(result),
      stored.dispatchedAt.getTime(),
      Date.now(),
    ),
  );
  return { sourceSeq, finishReason, eventId: accepted.eventId };
}

export async function receiveExternal(
  db: LobeChatDatabase,
  config: LoopDeployment,
  turnId: string,
  actor: Scope,
  body: ExternalInput,
): Promise<Ack> {
  const events = body.mode === 'batch' ? prepareEvents(turnId, body) : [];
  let last: Ack | undefined;
  do {
    const slice: PreparedEvent[] = [];
    let bytes = 0;
    while (events.length && slice.length < 16 && (!bytes || bytes + events[0].size <= 128 * 1024)) {
      const item = events.shift()!;
      bytes += item.size;
      slice.push(item);
    }
    const deliveries: UsageDelivery[] = [];
    let ack: Ack;
    try {
      const apply = (turn: LockedTurn) => ingest(turn, actor, body, slice, deliveries);
      // Event batches have their own monotonic producer sequence. Only
      // transitions that change control or close the action need a handoff.
      ack =
        body.mode === 'batch' || body.mode === 'probe'
          ? await withLockedTurn(db, config, turnId, apply)
          : await controlledTurn(
              db,
              config,
              turnId,
              {
                ...change(
                  'external',
                  body.dispatchId + '/' + body.mode,
                  actor.userId,
                  actor.workspaceId ?? null,
                  body,
                ),
                finish: body.mode !== 'claim',
              },
              apply,
              async (snapshot) => {
                if (
                  snapshot.row.userId !== actor.userId ||
                  (snapshot.row.workspaceId ?? null) !== (actor.workspaceId ?? null)
                )
                  revoked();
                await assertStillAuthorized(snapshot);
              },
            );
    } catch (error) {
      if (error instanceof ConnectError) throw error;
      // No database error detail or untrusted output escapes the host.
      if (last) return { ...last, retryFrom: last.sourceSeq + 1 };
      throw new Error('External transcript was not acknowledged', { cause: error });
    }
    scheduleUsage(db, config.LOOP_DEPLOYMENT_ID, deliveries);
    if (ack.eventId) scheduleCommand(db, config, ack.eventId);
    delete ack.eventId;
    last = ack;
    if (ack.stopRequested || ack.resyncSnapshots?.length || ack.retryFrom) return ack;
  } while (events.length);
  return last;
}

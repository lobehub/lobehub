import { ConnectError } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { makeReceipt, record } from '../actions';
import { asAction, lockAction } from '../actionState';
import { records } from '../execution';
import { scheduleCommand } from '../inbox';
import { change } from '../mutation';
import { fenced, invalid, type LockedTurn, reused, revoked, type Scope } from '../state';
import { assertStillAuthorized, controlledTurn, withLockedTurn, writeState } from '../transaction';
import { claimAttachments } from './attachments';
import { type ExternalLogin, resolveExternalLogin } from './login';
import { delegatedCallId } from './plan';
import { projectExternal } from './projection';
import { confirmSteers, pollSteering } from './steering';
import { type ExternalFinishReason, externalHead, terminalPayload } from './terminal';
import { type ExternalInput, type PreparedEvent, prepareEvents } from './wire';

type Ack = {
  attachments?: Awaited<ReturnType<typeof claimAttachments>>;
  confirmedSteers?: string[];
  login?: ExternalLogin;
  steering?: Awaited<ReturnType<typeof pollSteering>>;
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
  const grant = await records(db, row.id).get<string>('dispatch', body.dispatchId);
  if (!grant) revoked();
  const stored = await lockAction(turn, grant.data);
  if (stored.ownerTurn !== row.id || stored.dispatchId !== body.dispatchId) revoked();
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
    if (!head.producerId && (stored.status !== 'claimed' || ack.stopRequested)) fenced();
    const attachments =
      !sourceSeq && !ack.stopRequested && !head.finishReason && stored.status === 'claimed'
        ? await claimAttachments(turn, proposal.call.argumentsJson)
        : undefined;
    if (!head.producerId) {
      await writeState(turn, {
        ...state,
        external: { ...head, producerId: body.producerId, dispatchId: body.dispatchId },
      });
    }
    return { ...ack, topicId: row.topicId ?? undefined, ...(attachments && { attachments }) };
  }
  if (!head.producerId) revoked();
  if (body.mode === 'probe') return ack;
  if (body.mode === 'steer' || body.mode === 'returnSteer' || body.mode === 'steerControl') {
    if (head.finishReason || ack.stopRequested || stored.status !== 'claimed') return ack;
    return { ...ack, steering: await pollSteering(turn, body) };
  }
  if (body.mode === 'batch') {
    if (ack.stopRequested && !head.finishReason) return ack;
    if (!head.finishReason && stored.status !== 'claimed') fenced();
    return projectExternal(turn, head, slice);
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
  let claimed: LockedTurn | undefined;
  do {
    const slice: PreparedEvent[] = [];
    let bytes = 0;
    while (events.length && slice.length < 16 && (!bytes || bytes + events[0].size <= 128 * 1024)) {
      const item = events.shift()!;
      bytes += item.size;
      slice.push(item);
    }
    let ack: Ack;
    try {
      const apply = (turn: LockedTurn) => {
        if (body.mode === 'claim') claimed = turn;
        return ingest(turn, actor, body, slice);
      };
      // Event batches have their own monotonic producer sequence. Only
      // transitions that change control or close the action need a handoff.
      ack =
        body.mode !== 'claim' && body.mode !== 'finish'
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
    if (ack.confirmedSteers) {
      await confirmSteers(turnId, ack.confirmedSteers).catch(() => {
        console.warn('[AgentLoop] External steer acknowledgement deferred');
      });
      delete ack.confirmedSteers;
    }
    if (ack.eventId) scheduleCommand(db, config, ack.eventId);
    delete ack.eventId;
    if (
      body.mode === 'claim' &&
      claimed &&
      !ack.sourceSeq &&
      !ack.finishReason &&
      !ack.stopRequested
    ) {
      const { acceptsLogin, ...run } = body;
      const login = await resolveExternalLogin({ ...claimed, db }).catch(() => null);
      // Never let the run bill an account the user did not pick.
      if (login === null || (login && !acceptsLogin)) {
        console.warn('[AgentLoop] External login unavailable', { turnId });
        return receiveExternal(db, config, turnId, actor, {
          ...run,
          finishReason: 'error',
          mode: 'finish',
          sourceSeq: 0,
        });
      }
      if (login) ack.login = login;
    }
    last = ack;
    if (ack.stopRequested || ack.resyncSnapshots?.length || ack.retryFrom) return ack;
  } while (events.length);
  return last;
}

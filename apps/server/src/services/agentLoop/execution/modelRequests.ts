import { setTimeout as delay } from 'node:timers/promises';

import { Code, ConnectError } from '@connectrpc/connect';
import type { LoopAttemptTiming, ModelUsage } from '@lobechat/types';

import type { LobeChatDatabase } from '@/database/type';

import { type AttemptOutput, outputId } from '../attemptOutput';
import { connection, records } from '../execution';
import { type LockedTurn, reused } from '../state';

type Disposition = 'not_sent' | 'rejected' | 'sent' | 'unknown';
export type ModelRequest = {
  turnId: string;
  attemptId: string;
  requestKey: string;
  epoch: number;
  iterationNo: number;
  model: string;
  provider: string;
  digest: string;
  /** Set on a request that shortened the history instead of answering. */
  purpose?: 'compaction';
  createdAt?: Date;
  completedAt?: Date;
  status: 'dispatched' | 'completed' | 'failed' | 'unknown';
  upstreamId?: string;
  evidenceVersion?: string;
  disposition?: Disposition;
  usage?: ModelUsage;
  timing?: LoopAttemptTiming;
  /** The host keeps more of this answer than the worker carries. */
  hasOutput?: true;
};

// Separate immutable keys fence both attempt retries and requests replayed
// under a new attempt ID. The paging index shares the same epoch and head CAS.
export async function registerRequest(turn: LockedTurn, request: ModelRequest) {
  const { row, db } = turn;
  const previous = turn.state.attemptCursor;
  const { attemptId, iterationNo } = request;
  const attemptNo = previous?.iterationNo === iterationNo ? previous.attemptNo + 1 : 1;
  const count = (previous?.count ?? 0) + 1;
  const next = {
    ...turn.state,
    phase: 'dispatched' as const,
    attemptId,
    attemptCursor: { count, attemptNo, iterationNo },
    ...(request.purpose === 'compaction' && { compactedIteration: iterationNo }),
  };
  try {
    const changed = await records(db, row.id).mutate([
      { collection: 'attempt', id: request.requestKey, data: request.attemptId },
      {
        collection: 'model',
        id: request.attemptId,
        data: { ...request, createdAt: request.createdAt ?? new Date() },
      },
      { collection: 'head', id: 'state', data: next, version: turn.headVersion },
      { collection: 'context', id: 'position:' + count, data: { attemptId, attemptNo } },
    ]);
    turn.state = next;
    turn.headVersion = changed[2].version;
  } catch (e) {
    if (e instanceof ConnectError && e.code === Code.Aborted) reused();
    throw e;
  }
}

export async function modelRequests(db: LobeChatDatabase, turnId: string, ids?: string[]) {
  const rows = await records(db, turnId).list<ModelRequest>('model', ids);
  return rows
    .map(({ data: r, writtenAt }) => ({
      ...r,
      createdAt: r.createdAt ? new Date(r.createdAt) : writtenAt,
      completedAt: r.completedAt ? new Date(r.completedAt) : null,
      usage: r.usage ?? null,
      timing: r.timing ?? null,
      upstreamId: r.upstreamId ?? null,
      disposition: r.disposition ?? null,
    }))
    .sort((a, b) => a.iterationNo - b.iterationNo || a.createdAt.getTime() - b.createdAt.getTime());
}

export type Aggregate = {
  calls: number;
  tokens: number;
  input: number;
  output: number;
  cost: number;
};

// A provider may finish after the worker that issued a request loses its
// lease. Verify the original attempt first. A retry under the current epoch
// is scoped to these two evidence keys and cannot change the execution head,
// begin another request, move the cursor or dispatch an action.
/** How long a finished request waits for a worker to take over its turn. */
const takeoverMs = 60_000;

export async function completeRequest(
  db: LobeChatDatabase,
  keys: { turnId: string; attemptId: string; epoch: bigint; requestKey: string },
  result: Pick<ModelRequest, 'status' | 'disposition' | 'timing' | 'usage' | 'upstreamId'> &
    // A summary may come from another model than the one the step answers with.
    Partial<Pick<ModelRequest, 'model' | 'provider'>>,
  output?: AttemptOutput,
  version = 1n,
) {
  const { turnId, attemptId } = keys;
  let epoch = keys.epoch;
  const abandonedAt = Date.now() + takeoverMs;
  let waits = 0;
  for (let retry = 0; ; retry++) {
    const store = records(db, turnId, epoch);
    const [prior, previous] = await Promise.all([
      store.get<ModelRequest>('model', attemptId),
      store.get<Aggregate>('context', 'usage'),
    ]);
    if (
      !prior ||
      prior.data.epoch !== Number(keys.epoch) ||
      prior.data.turnId !== turnId ||
      prior.data.attemptId !== attemptId ||
      prior.data.requestKey !== keys.requestKey
    )
      return;
    const old = prior.data;
    const first = old.status === 'dispatched';
    const revision = version > 0n ? version : 1n;
    if (!first) {
      const recorded = BigInt(old.evidenceVersion ?? 1);
      if (!result.usage || revision < recorded) return;
      // Redis may have accepted this receipt just before the SQL correction
      // failed. Reconcile the stored evidence, never the replay's payload.
      if (revision === recorded) return !!old.usage;
    }
    const {
      calls,
      input,
      output: written,
      cost,
      tokens,
    } = previous?.data ?? {
      calls: 0,
      input: 0,
      output: 0,
      cost: 0,
      tokens: 0,
    };
    const usage = first ? result.usage : { ...old.usage, ...result.usage };
    const change = (key: keyof ModelUsage) => (usage?.[key] ?? 0) - (old.usage?.[key] ?? 0);
    const completed = {
      ...old,
      ...(first && {
        ...result,
        completedAt: new Date(),
        ...(output && { hasOutput: true as const }),
      }),
      usage,
      evidenceVersion: String(revision),
    };
    try {
      await store.mutate([
        ...(first && output
          ? [{ collection: 'context' as const, id: outputId(attemptId), data: output }]
          : []),
        { collection: 'model', id: attemptId, data: completed, version: prior.version },
        {
          collection: 'context',
          id: 'usage',
          version: previous?.version,
          data: {
            calls: calls + Number(first),
            input: input + change('totalInputTokens'),
            output: written + change('totalOutputTokens'),
            tokens: tokens + change('totalTokens'),
            cost: cost + change('cost'),
          },
        },
      ]);
    } catch (error) {
      if (
        retry >= 5 ||
        !(error instanceof ConnectError) ||
        (error.code !== Code.FailedPrecondition && error.code !== Code.Aborted)
      )
        throw error;
      const current = await connection(db).dispatch.inspect({ turnId });
      if (!current.found) return;
      // The worker of this request lost its lease and no other has taken the
      // turn yet. Only the next owner can record what the provider charged.
      const ownerless =
        current.epoch === epoch && !!current.epoch && Number(current.leaseUntilMs) <= Date.now();
      if (ownerless && Date.now() < abandonedAt) {
        await delay(Math.min(100 * 2 ** waits++, 2000));
        retry--;
      }
      epoch = current.epoch;
      continue;
    }
    if (!usage) return;
    // The coordinator seals before the host takes its terminal SQL lock.
    // A later seal will necessarily observe this CAS in summarizeAttempts.
    if (!first || epoch !== keys.epoch || result.status === 'unknown') return true;
    const current = await connection(db).dispatch.inspect({ turnId });
    return current.epoch !== epoch || ['committing', 'notifying', 'done'].includes(current.phase);
  }
}

// Insertion order comes from the single dispatch cursor. Redis key ordering,
// host clocks and epoch transfers cannot reorder retries. One range takes
// two bounded batch reads instead of scanning every request in a long turn.
export async function attemptPage(
  db: LobeChatDatabase,
  turnId: string,
  offset: number,
  size: number,
) {
  const ids = Array.from({ length: size }, (_, i) => 'position:' + (offset + i + 1));
  const index = await records(db, turnId).list<{ attemptId: string; attemptNo: number }>(
    'context',
    ids,
  );
  const positions = new Map(index.map((entry) => [entry.id, entry.data]));
  const attempts = await modelRequests(
    db,
    turnId,
    index.map((entry) => entry.data.attemptId),
  );
  const byId = new Map(attempts.map((item) => [item.attemptId, item]));
  return ids.flatMap((id) => {
    const position = positions.get(id);
    const attempt = position && byId.get(position.attemptId);
    return attempt && position ? [{ ...attempt, attemptNo: position.attemptNo }] : [];
  });
}

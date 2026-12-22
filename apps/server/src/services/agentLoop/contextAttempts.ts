import type { LoopContextAttempt } from '@lobechat/types';

import { records } from './execution';
import { attemptPage } from './execution/modelRequests';
import { readWait } from './execution/waits';
import type { LockedTurn, LoopState } from './state';

// Fetch bounded metadata only on an explicit panel read. Row numbers are
// per iteration and assigned before LIMIT, even across a recovered epoch.
const visible = 8;
const counter = (value?: number) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export async function recentAttempts({ db, row, state }: LockedTurn) {
  const cursor =
    state.attemptCursor ??
    (state.phase === 'committed'
      ? (await records(db, row.id).get<LoopState>('head', 'state'))?.data.attemptCursor
      : undefined);
  const count = cursor?.count ?? 0;
  const rows = await attemptPage(
    db,
    row.id,
    Math.max(0, count - visible),
    Math.min(visible, count),
  );
  const history: LoopContextAttempt[] = rows.map((item) => {
    const { attemptNo, attemptId, disposition, model, provider, iterationNo, status, usage } = item;
    const result =
      status === 'dispatched'
        ? state.phase === 'committed'
          ? 'unknown'
          : 'reserved'
        : disposition === 'not_sent' || disposition === 'rejected'
          ? disposition
          : status;
    return {
      attemptId,
      attemptNo,
      iterationNo,
      model,
      provider,
      status: result,
      sentAtMs: counter(item.timing?.providerSentAtMs),
      input: counter(usage?.totalInputTokens),
      output: counter(usage?.totalOutputTokens),
      cached: counter(usage?.inputCachedTokens),
      total: counter(usage?.totalTokens),
    };
  });
  return { attempts: history, moreAttempts: count > visible };
}

// A parked turn has no live worker. Expose only its validated context,
// never the private draft text or the continuation token.
export async function parkedContext({ db, row, state }: LockedTurn) {
  const entry = await readWait(db, row.id);
  return entry?.active && entry.epoch === state.epoch && entry.deploymentId === state.deploymentId
    ? entry.parkedView?.context
    : undefined;
}

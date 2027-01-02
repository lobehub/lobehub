import { createHash } from 'node:crypto';

import type { SignalItem } from '@lobechat/types';

import type { InboundWebhookView } from '@/database/models/inboundWebhook';

import type { InboundWebhookKindHandler } from './kinds/types';
import { MAX_EVENTS_PER_PROMPT } from './limits';

/**
 * The name of a signal's group in queue messages and Redis keys. A digest, because a thread key is
 * the caller's own text.
 */
export const wakeGroupOf = (
  kind: InboundWebhookKindHandler,
  row: InboundWebhookView,
  signal: SignalItem,
): string => createHash('sha256').update(kind.groupKey(row, signal)).digest('hex').slice(0, 32);

/**
 * The batch one wake runs, from the signals it could claim (oldest first): the oldest group that is
 * not in `exclude`, as many of its signals as one wake-up message carries. The rest stay pending
 * for the next wake.
 */
export const nextBatch = (
  kind: InboundWebhookKindHandler,
  row: InboundWebhookView,
  signals: SignalItem[],
  exclude: ReadonlySet<string>,
): SignalItem[] => {
  const first = signals.find((signal) => !exclude.has(kind.groupKey(row, signal)));
  if (!first) return [];
  const key = kind.groupKey(row, first);
  const group = signals.filter((signal) => kind.groupKey(row, signal) === key);
  // The end of a subscription is told last: an event left behind it could not start a run anymore.
  const isEnd = (signal: SignalItem) => signal.metadata.extra?.control === 'terminated';
  return [...group.filter((signal) => !isEnd(signal)), ...group.filter(isEnd)].slice(
    0,
    MAX_EVENTS_PER_PROMPT,
  );
};

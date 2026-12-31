import { createHash } from 'node:crypto';

import type { SignalItem } from '@lobechat/types';

import type { InboundWebhookView } from '@/database/models/inboundWebhook';

import type { InboundWebhookKindHandler } from './kinds/types';

/**
 * The name of a signal's group in queue messages and Redis keys. A digest, because a thread key is
 * the caller's own text.
 */
export const wakeGroupOf = (
  kind: InboundWebhookKindHandler,
  row: InboundWebhookView,
  signal: SignalItem,
): string | undefined => {
  const key = kind.groupKey?.(row, signal);
  return key === undefined
    ? undefined
    : createHash('sha256').update(key).digest('hex').slice(0, 32);
};

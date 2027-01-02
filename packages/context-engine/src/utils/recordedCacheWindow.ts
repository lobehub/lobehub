import type { MessagePromptCache } from '@lobechat/types';

import { toEpochMs } from './toEpochMs';

interface CacheStep {
  metadata?: {
    promptCache?: MessagePromptCache;
    promptCacheEstimate?: '5m' | '1h';
    steer?: boolean;
    steerOperationId?: string | null;
  } | null;
  model?: string | null;
  provider?: string | null;
}

interface TurnMessage extends CacheStep {
  children?: readonly (CacheStep & { council?: unknown })[];
  content?: unknown;
  createdAt?: unknown;
  id?: string;
  role: string;
}

// Match VerifyMessageProcessor and TaskCallbackMessageProcessor before they run.
export const promptCacheRole = ({ content, role }: Pick<TurnMessage, 'content' | 'role'>) => {
  if (role !== 'verify' && role !== 'taskCallback') return role;

  return typeof content === 'string' && content.trim() ? 'user' : undefined;
};

export const isPromptUser = (message: Pick<TurnMessage, 'content' | 'role'>) =>
  promptCacheRole(message) === 'user';

const responseStep = (message: TurnMessage | undefined, edge: 'first' | 'last') => {
  if (!message || !['assistant', 'assistantGroup', 'supervisor'].includes(message.role)) return;

  const { children } = message;
  const step = children?.length
    ? edge === 'first'
      ? children.find((child) => !child.council)
      : children.findLast((child) => !child.council)
    : message;
  if (!step) return;

  return {
    cache: step.metadata?.promptCache,
    estimate: step.metadata?.promptCacheEstimate,
    model: step.model ?? message.model,
    provider: step.provider ?? message.provider,
  };
};

const cacheRead = (
  messages: readonly TurnMessage[],
  trigger: number,
  target: CacheStep,
): { warm?: boolean; window?: number } | undefined => {
  let index = trigger - 1;
  let activity: TurnMessage | undefined;
  for (; index >= 0; index--) {
    const message = messages[index];
    if (!message || !promptCacheRole(message)) continue;
    activity ??= message;
    if (message.role !== 'tool') break;
  }
  const previous = responseStep(messages[index], 'last');
  const cache = previous?.cache;
  if (!previous?.model || !previous.provider || !cache || !Number.isFinite(cache.requestStartedAt))
    return;
  if (previous.model !== target.model || previous.provider !== target.provider)
    return { warm: false };

  const activityAt = toEpochMs(activity?.createdAt);
  if ((cache.ttlSeconds !== 300 && cache.ttlSeconds !== 3600) || activityAt === undefined) return;

  const expiresAt = cache.requestStartedAt + cache.ttlSeconds * 1000;
  const start = toEpochMs(messages[trigger]?.createdAt);
  return {
    warm: start === undefined ? undefined : start <= expiresAt,
    window: expiresAt - activityAt,
  };
};

/** Index snapshots measure idle time from the preceding row, which may be
 * the start of a group or a tool finishing after the request started. */
export const recordedCacheWindow = (
  messages: readonly TurnMessage[],
  trigger: number,
  target?: { model: string; provider: string },
): number | undefined => {
  if (target?.provider !== 'anthropic' && target?.provider !== 'bedrock') return;

  return cacheRead(messages, trigger, target)?.window;
};

export interface CacheTurn {
  recordedProvider?: string;
  warm?: boolean;
  writeOneHour: boolean;
}

/**
 * Read the raw steps before empty replies and display-only rows are removed.
 * The preceding request controls reuse. The first request of the turn being
 * replayed controls rewrite cost, regardless of later changes to preferences.
 */
export const promptCacheTurns = (
  messages: readonly TurnMessage[],
  target: { model: string; provider: string },
  current?: '5m' | '1h' | false,
): ReadonlyMap<string, CacheTurn> | undefined => {
  const turns = new Map<string, CacheTurn>();
  // A named or legacy steer continues the running turn. A null operation can
  // start a new server turn ("send now") or join a run in the browser.
  const isTrigger = (m: TurnMessage) =>
    (!m.metadata?.steer || m.metadata.steerOperationId === null) && isPromptUser(m);
  const latest = messages.findLastIndex(isTrigger);
  const firstResponse = (trigger: number) => {
    for (let i = trigger + 1; i < messages.length && !isTrigger(messages[i]); i++) {
      const step = responseStep(messages[i], 'first');
      // A placeholder has no estimate yet. Never borrow a later step's policy.
      if (step) return step.cache || step.estimate ? step : undefined;
    }
  };

  for (const [i, trigger] of messages.entries()) {
    if (!isTrigger(trigger) || !trigger.id) continue;

    const first = firstResponse(i);
    // Disabling the next request cannot change a trim already priced for this turn.
    if (!first && (i !== latest || current === false)) continue;

    const request = first ?? target;
    if (!request.model || (request.provider !== 'anthropic' && request.provider !== 'bedrock'))
      continue;

    // Auto may be promoted later when the provider sees the final tool list.
    // Replay the original estimate, even if that request ultimately used 1h.
    // A successful fallback may have no cache lifetime. Its estimate is never a read signal.
    const writeOneHour = first
      ? first.cache?.explicitOneHour === true || first.estimate === '1h'
      : current === '1h';
    const warm = cacheRead(messages, i, request)?.warm;
    // Keep send-now boundaries even when the preceding reply has no timing.
    // Browser runs disable the current estimate and leave responses unstamped.
    if (first || warm !== undefined || writeOneHour || trigger.metadata?.steer)
      turns.set(trigger.id, { recordedProvider: first?.provider ?? undefined, warm, writeOneHour });
  }
  return turns.size ? turns : undefined;
};

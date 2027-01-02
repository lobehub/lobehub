import { cacheEconomicsForProvider } from '@lobechat/context-engine';
import type { MessagePromptCache } from '@lobechat/types';

import type { CompressionCacheSignal } from '../types';

interface CacheTimingStep {
  createdAt?: unknown;
  id?: string;
  metadata?: { promptCache?: MessagePromptCache } | null;
  model?: string | null;
  provider?: string | null;
}

interface CacheTimingMessage extends CacheTimingStep {
  children?: readonly CacheTimingStep[] | null;
  role?: string;
}

/**
 * Roles that carry an LLM request. The server step context is the
 * conversation-flow flat list, which folds a tool-calling turn into one
 * `assistantGroup` (or `supervisor`) row whose metadata holds the last
 * recorded `promptCache`.
 */
const REQUEST_ROLES = new Set(['assistant', 'assistantGroup', 'supervisor']);

const toEpochMs = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? undefined : time;
  }
  if (typeof value === 'string' && value) {
    const time = Date.parse(value);
    return Number.isNaN(time) ? undefined : time;
  }
  return undefined;
};

/**
 * Judges cache warmth from the latest assistant turn — the last request that
 * read or wrote the prefix.
 *
 * An assistant turn whose request asked for caching records `promptCache`
 * (request start + requested TTL), which is exact. Without it (providers with
 * automatic caching), the turn's `createdAt` is measured against the provider's
 * typical TTL; a folded group row carries its first member's time, so this
 * errs toward cold. No assistant turn means nothing was cached yet, and a turn
 * answered by another model or provider cached a prefix this request cannot
 * read, so both are cold.
 *
 * `pendingAssistantId` is the row the interrupted request would have filled. It
 * is created (or seeded) for this call, so its time is not a past request.
 */
export const resolveCompressionCacheSignal = ({
  messages,
  model,
  now = Date.now(),
  pendingAssistantId,
  provider,
}: {
  messages: readonly CacheTimingMessage[];
  model?: string;
  now?: number;
  pendingAssistantId?: string;
  provider?: string;
}): CompressionCacheSignal => {
  const fallbackTtlMs = cacheEconomicsForProvider(provider).ttlMs;
  const lastAssistant = messages.findLast(
    (message) =>
      REQUEST_ROLES.has(message?.role ?? '') &&
      (!pendingAssistantId || message.id !== pendingAssistantId),
  );
  if (!lastAssistant) return { ttlMs: fallbackTtlMs, warm: false };

  // A folded row can show the first model even when a later step recorded the cache.
  const cachedStep =
    lastAssistant.role === 'assistant'
      ? undefined
      : lastAssistant.children?.findLast((step) => step?.metadata?.promptCache);
  const cacheModel = cachedStep?.model ?? lastAssistant.model;
  const cacheProvider = cachedStep?.provider ?? lastAssistant.provider;
  const switchedModel =
    (!!model && !!cacheModel && cacheModel !== model) ||
    (!!provider && !!cacheProvider && cacheProvider !== provider);

  const promptCache = cachedStep?.metadata?.promptCache ?? lastAssistant.metadata?.promptCache;
  if (promptCache && Number.isFinite(promptCache.requestStartedAt)) {
    const ttlMs = promptCache.ttlSeconds * 1000;
    const gapMs = now - promptCache.requestStartedAt;
    return { gapMs, ttlMs, warm: !switchedModel && gapMs >= 0 && gapMs <= ttlMs };
  }

  const lastRequestAt = toEpochMs(lastAssistant.createdAt);
  if (lastRequestAt === undefined) return { ttlMs: fallbackTtlMs, warm: false };

  const gapMs = now - lastRequestAt;
  return {
    gapMs,
    ttlMs: fallbackTtlMs,
    warm: !switchedModel && gapMs >= 0 && gapMs <= fallbackTtlMs,
  };
};

/**
 * Milliseconds since the latest request this conversation is known to have
 * made, erring toward a short gap (a warm verdict). Use it where a wrong cold
 * verdict costs money, e.g. compressing early on an expired cache.
 *
 * Unlike {@link resolveCompressionCacheSignal}, which reads one timestamp of the
 * latest assistant row and errs toward cold, this takes the newest of its
 * `promptCache.requestStartedAt`, its `createdAt`, and the `createdAt` of every
 * folded step. A group row keeps the `promptCache` of the last step that recorded
 * one, so a later step on an automatically caching provider (which records none
 * without a cache hit) would otherwise look stale.
 *
 * `undefined` without an earlier assistant row or any timestamp on it.
 */
export const resolveLatestRequestGapMs = ({
  messages,
  now = Date.now(),
  pendingAssistantId,
}: {
  messages: readonly CacheTimingMessage[];
  now?: number;
  pendingAssistantId?: string;
}): number | undefined => {
  const lastAssistant = messages.findLast(
    (message) =>
      REQUEST_ROLES.has(message?.role ?? '') &&
      (!pendingAssistantId || message.id !== pendingAssistantId),
  );
  if (!lastAssistant) return undefined;

  const stamps = [
    lastAssistant.metadata?.promptCache?.requestStartedAt,
    toEpochMs(lastAssistant.createdAt),
    ...(lastAssistant.children ?? []).map((child) => toEpochMs(child?.createdAt)),
  ].filter((stamp): stamp is number => typeof stamp === 'number' && Number.isFinite(stamp));
  if (stamps.length === 0) return undefined;

  return now - Math.max(...stamps);
};

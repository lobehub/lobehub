import { useState } from 'react';

/**
 * How many main conversations stay mounted. Five covers the handful of Channels someone moves
 * between at once; past it the least recently opened one is rebuilt from the cached view.
 */
export const MAX_KEPT_CONVERSATIONS = 5;

export interface KeptConversations {
  /** Most recently opened first; the last one is evicted next. */
  recent: string[];
  /** Render order. A new Channel takes the evicted one's slot, so kept DOM never moves. */
  slots: string[];
}

export const NO_KEPT_CONVERSATIONS: KeptConversations = { recent: [], slots: [] };

/** Open `channelId`, keeping at most `max` conversations; returns `kept` itself when unchanged. */
export const keepConversation = (
  kept: KeptConversations,
  channelId: string,
  max = MAX_KEPT_CONVERSATIONS,
): KeptConversations => {
  if (kept.recent[0] === channelId) return kept;
  const recent = [channelId, ...kept.recent.filter((id) => id !== channelId)];
  if (kept.slots.includes(channelId)) return { recent, slots: kept.slots };
  if (kept.slots.length < max) return { recent, slots: [...kept.slots, channelId] };
  const evicted = recent[max];
  return {
    recent: recent.slice(0, max),
    slots: kept.slots.map((id) => (id === evicted ? channelId : id)),
  };
};

/**
 * The Channels whose main conversation stays mounted beside the open one, in render order.
 * Rebuilding a conversation renders every message again, which held a switch back to a visited
 * Channel for ~300ms; a kept one is only revealed. A new cache scope (workspace) starts over.
 */
export const useKeptConversations = (channelId: string | undefined, scope: string) => {
  const [state, setState] = useState(() => ({
    kept: channelId ? keepConversation(NO_KEPT_CONVERSATIONS, channelId) : NO_KEPT_CONVERSATIONS,
    scope,
  }));
  const base = state.scope === scope ? state.kept : NO_KEPT_CONVERSATIONS;
  const kept = channelId ? keepConversation(base, channelId) : base;
  // Derived during render, so the switch commits with the Channel already in place.
  if (kept !== state.kept || state.scope !== scope) setState({ kept, scope });
  return kept.slots;
};

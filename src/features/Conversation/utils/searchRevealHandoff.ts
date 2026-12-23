/**
 * Short-lived in-memory handoff from unified search (CommandMenu) into a
 * mounted Conversation view, so navigating to a message or topic carries the
 * searched keyword for highlighting and optional TopicSearchPane auto-open.
 */
export const SEARCH_REVEAL_HANDOFF_TTL_MS = 15_000;

export interface SearchRevealHandoff {
  createdAt: number;
  messageId?: string;
  openTopicSearch?: boolean;
  query: string;
  topicId: string;
}

export interface SearchRevealHandoffInput {
  messageId?: string;
  openTopicSearch?: boolean;
  query: string;
  topicId: string;
}

type Listener = (topicId: string) => void;

const handoffs = new Map<string, SearchRevealHandoff>();
const listeners = new Set<Listener>();
const activeTopicSearchPanes = new Set<string>();
const activePaneListeners = new Set<() => void>();

const notifyActivePaneListeners = () => {
  for (const listener of activePaneListeners) listener();
};

const isExpired = (entry: SearchRevealHandoff, now: number) =>
  now - entry.createdAt > SEARCH_REVEAL_HANDOFF_TTL_MS;

const pruneExpired = (now: number) => {
  for (const [topicId, entry] of handoffs) {
    if (isExpired(entry, now)) handoffs.delete(topicId);
  }
};

const notify = (topicId: string) => {
  for (const listener of listeners) listener(topicId);
};

export const setSearchRevealHandoff = (
  input: SearchRevealHandoffInput,
  now: number = Date.now(),
): void => {
  const query = input.query.trim();
  if (!input.topicId || !query) return;

  pruneExpired(now);
  handoffs.set(input.topicId, {
    createdAt: now,
    messageId: input.messageId,
    openTopicSearch: input.openTopicSearch,
    query,
    topicId: input.topicId,
  });
  notify(input.topicId);
};

export const peekSearchRevealHandoff = (
  topicId: string | undefined,
  now: number = Date.now(),
): SearchRevealHandoff | undefined => {
  if (!topicId) return undefined;
  const entry = handoffs.get(topicId);
  if (!entry) return undefined;
  if (isExpired(entry, now)) {
    handoffs.delete(topicId);
    return undefined;
  }
  return entry;
};

export const consumeSearchRevealHandoff = (
  topicId: string | undefined,
  predicate?: (entry: SearchRevealHandoff) => boolean,
  now: number = Date.now(),
): SearchRevealHandoff | undefined => {
  const entry = peekSearchRevealHandoff(topicId, now);
  if (!entry) return undefined;
  if (predicate && !predicate(entry)) return undefined;
  handoffs.delete(entry.topicId);
  return entry;
};

export const clearSearchRevealHandoff = (topicId?: string): void => {
  if (topicId) {
    handoffs.delete(topicId);
    return;
  }
  handoffs.clear();
  activeTopicSearchPanes.clear();
};

export const subscribeSearchRevealHandoff = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const setTopicSearchPaneActive = (topicId: string, active: boolean): void => {
  if (!topicId) return;
  const changed = active
    ? !activeTopicSearchPanes.has(topicId) && (activeTopicSearchPanes.add(topicId), true)
    : activeTopicSearchPanes.delete(topicId);
  if (!changed) return;
  notifyActivePaneListeners();
};

export const isTopicSearchPaneActive = (topicId: string | undefined): boolean =>
  Boolean(topicId && activeTopicSearchPanes.has(topicId));

export const subscribeTopicSearchPaneActive = (listener: () => void): (() => void) => {
  activePaneListeners.add(listener);
  return () => {
    activePaneListeners.delete(listener);
  };
};

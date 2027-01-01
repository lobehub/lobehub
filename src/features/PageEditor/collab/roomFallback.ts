import { useSyncExternalStore } from 'react';

/** How many times a page may start over from its room in one session. */
export const MAX_ROOM_RESETS = 3;

/**
 * Why a page stays on its stored body for the session:
 * - `unreadable`: this client cannot read its room;
 * - `too_large`: the room refused the page before it joined, and large
 *   documents are on, so one member at a time edits the stored body.
 */
export type RoomFallbackReason = 'too_large' | 'unreadable';

const resets = new Map<string, number>();
const fallbacks = new Map<string, RoomFallbackReason>();
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((listener) => listener());

const markFallback = (documentId: string, reason: RoomFallbackReason) => {
  if (fallbacks.has(documentId)) return;
  fallbacks.set(documentId, reason);
  notify();
};

/**
 * Keeps a page on its stored body for the rest of the session: this client cannot
 * read its room. The stored body saves over HTTP and the server writes it into the room.
 */
export const markRoomUnreadable = (documentId: string) => markFallback(documentId, 'unreadable');

/**
 * Keeps a page its room refused as too large on its stored body for the rest of
 * the session: it saves over HTTP under the page's edit lock, like a page
 * without rooms, so one member edits it at a time.
 */
export const markRoomTooLarge = (documentId: string) => markFallback(documentId, 'too_large');

/**
 * Counts a page starting over from its room. Past {@link MAX_ROOM_RESETS} the room
 * keeps handing it something it cannot hold, so the page leaves it; resolves false then.
 */
export const noteRoomReset = (documentId: string) => {
  const count = (resets.get(documentId) ?? 0) + 1;
  resets.set(documentId, count);
  if (count <= MAX_ROOM_RESETS) return true;
  markRoomUnreadable(documentId);
  return false;
};

export const getRoomFallback = (documentId: string | undefined) =>
  documentId ? fallbacks.get(documentId) : undefined;

export const isRoomUnreadable = (documentId: string | undefined) =>
  getRoomFallback(documentId) === 'unreadable';

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Why the page stays on its stored body this session, if it does. */
export const useRoomFallback = (documentId: string | undefined) =>
  useSyncExternalStore(subscribe, () => getRoomFallback(documentId));

export const useRoomUnreadable = (documentId: string | undefined) =>
  useSyncExternalStore(subscribe, () => isRoomUnreadable(documentId));

/** For tests. */
export const resetRoomFallbacks = () => {
  resets.clear();
  fallbacks.clear();
  notify();
};

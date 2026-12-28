import { useSyncExternalStore } from 'react';

/** How many times a page may start over from its room in one session. */
export const MAX_ROOM_RESETS = 3;

const resets = new Map<string, number>();
const unreadable = new Set<string>();
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((listener) => listener());

/**
 * Keeps a page on its stored body for the rest of the session: this client cannot
 * read its room. The stored body saves over HTTP and the server writes it into the room.
 */
export const markRoomUnreadable = (documentId: string) => {
  if (unreadable.has(documentId)) return;
  unreadable.add(documentId);
  notify();
};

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

export const isRoomUnreadable = (documentId: string | undefined) =>
  !!documentId && unreadable.has(documentId);

export const useRoomUnreadable = (documentId: string | undefined) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => isRoomUnreadable(documentId),
  );

/** For tests. */
export const resetRoomFallbacks = () => {
  resets.clear();
  unreadable.clear();
  notify();
};

import { useSyncExternalStore } from 'react';

import { channelService } from '@/services/channel';

/**
 * Like Discord, the server signs attachment URLs for a day while the client keeps Channel pages
 * between fetches, so a stored URL can expire before its picture first loads. When one fails, the
 * client asks for a fresh signature by file id and paints that instead. Signatures are batched per
 * Channel, and kept for the session so every message showing the file gets the new one.
 */

/** Pictures that fail together (a page of expired screenshots) share one request. */
const BATCH_DELAY_MS = 50;
/** The server re-signs at most this many files per request. */
const BATCH_SIZE = 100;
/**
 * A file whose fresh URL failed within this window is not re-signed again: the file itself is
 * unreachable, and asking again would only loop.
 */
const RETRY_AFTER_MS = 60_000;

const freshUrls = new Map<string, { at: number; url: string }>();
const listeners = new Set<() => void>();
const queued = new Map<string, Set<string>>();
const inFlight = new Set<string>();
let version = 0;

const emit = () => {
  version += 1;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const flush = async (channelId: string) => {
  const ids = [...(queued.get(channelId) ?? [])];
  queued.delete(channelId);
  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    const batch = ids.slice(start, start + BATCH_SIZE);
    try {
      const signed = await channelService.refreshAttachmentUrls(channelId, batch);
      const at = Date.now();
      for (const { id, url } of signed) freshUrls.set(id, { at, url });
      if (signed.length) emit();
    } catch {
      // An older server, or a Channel the caller can no longer read: keep the broken picture.
    } finally {
      for (const id of batch) inFlight.delete(id);
    }
  }
};

/**
 * Asks for a fresh URL for `fileId` after `failedUrl` failed to load. Does nothing while one is
 * on its way, when a newer URL already replaced the failed one, or when a URL signed moments ago
 * failed too.
 */
export const refreshAttachmentUrl = (channelId: string, fileId: string, failedUrl: string) => {
  if (inFlight.has(fileId)) return;
  const fresh = freshUrls.get(fileId);
  if (fresh) {
    if (fresh.url !== failedUrl) return;
    if (Date.now() - fresh.at < RETRY_AFTER_MS) return;
  }

  inFlight.add(fileId);
  const ids = queued.get(channelId);
  if (ids) {
    ids.add(fileId);
    return;
  }
  queued.set(channelId, new Set([fileId]));
  setTimeout(() => void flush(channelId), BATCH_DELAY_MS);
};

/** The freshest URL known for an attachment: a re-signed one, else the one the page carried. */
export const freshAttachmentUrl = (file: { id: string; url: string }) =>
  freshUrls.get(file.id)?.url ?? file.url;

/** Re-renders the caller when a re-signed URL arrives, so it reads `freshAttachmentUrl` again. */
export const useFreshAttachmentUrls = () =>
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );

/** For tests: forgets every re-signed URL and pending request. */
export const resetAttachmentUrlRefresh = () => {
  freshUrls.clear();
  queued.clear();
  inFlight.clear();
  emit();
};

'use client';

import { fetchEventSource } from '@lobechat/utils/client';
import { useEffect, useRef } from 'react';

import { revalidateReplica } from '@/libs/replica';
import { documentService } from '@/services/document';
import { documentDetailResource } from '@/store/document/slices/document/projection';
import { documentCommentActions } from '@/store/documentComment';
import { pageSelectors, usePageStore } from '@/store/page';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/slices/auth/selectors';

import { shouldIgnoreResourceEvent } from './resourceEventUtils';
import { usePageEditorStore } from './store';

/** The stream answered with a status it will keep answering until something changes. */
class ResourceEventsStreamError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`SSE failed: ${status}`);
    this.status = status;
  }
}

const isTerminalStatus = (status: number) => status >= 400 && status < 500;

/**
 * The server can no longer show this document to the caller in the requested
 * workspace: it was deleted, made private by its creator, moved out, or the
 * caller's membership changed.
 */
const isDocumentUnavailableStatus = (status: number) => status === 403 || status === 404;

const buildHeaders = async (): Promise<Record<string, string>> => {
  // Mirror the tRPC lambda client so the SSE request carries the same auth +
  // workspace (X-Workspace-Id) context the server resolves against.
  const { createHeaderWithAuth } = await import('@/services/_auth');
  const headers = (await createHeaderWithAuth()) as Record<string, string>;
  const { getBusinessTrpcHeaders } = await import('@/business/client/trpc-headers');
  Object.assign(headers, await getBusinessTrpcHeaders());
  return headers;
};

/**
 * Subscribes the open workspace page to its realtime event stream so content
 * and lock state sync near-instantly instead of waiting for the polling
 * heartbeat. Mounted alongside {@link useDocumentLock}, but gated on the page
 * being a workspace page ONLY (not on holding the lock) — pure viewers must
 * receive updates too. Degrades silently to polling when the stream is
 * unavailable.
 *
 * `openedInWorkspaceId` is for a reader outside the page editor: its document
 * need not be in the page list the workspace is otherwise read from.
 */
export const useResourceEvents = (openedInWorkspaceId?: string) => {
  const documentId = usePageEditorStore((s) => s.documentId);
  const setLockState = usePageEditorStore((s) => s.setLockState);
  const lockOwnerId = usePageEditorStore((s) => s.lockOwnerId);
  const pageWorkspaceId = usePageStore(
    (s) => pageSelectors.getDocumentById(documentId)(s)?.workspaceId,
  );
  const workspaceId = openedInWorkspaceId ?? pageWorkspaceId;
  const myUserId = useUserStore(userProfileSelectors.userId);

  // Read at (re)open time only: a lock owner change (joining a room, gaining
  // edit access) must not tear down and re-open the stream.
  const lockOwnerIdRef = useRef(lockOwnerId);
  lockOwnerIdRef.current = lockOwnerId;

  // The stream that answered 4xx. Re-subscribing would only get the same answer
  // again, so it stays closed until the page or its workspace changes; the
  // lock heartbeat keeps the page in sync meanwhile.
  const closedStreamRef = useRef<string | undefined>(undefined);

  const enabled = Boolean(documentId && workspaceId);

  useEffect(() => {
    if (!enabled || !documentId) return;

    const streamKey = `${workspaceId}:${documentId}`;
    if (closedStreamRef.current === streamKey) return;
    closedStreamRef.current = undefined;

    const ac = new AbortController();
    let cancelled = false;

    const start = async () => {
      const headers = await buildHeaders();
      if (cancelled) return;

      void fetchEventSource(
        `/webapi/document/events?documentId=${encodeURIComponent(documentId)}`,
        {
          credentials: 'include',
          headers,
          onerror: (err: unknown) => {
            // fetchEventSource is one-shot: whatever happens here, this stream is
            // over and the lock heartbeat keeps the page synced. Never rethrow —
            // nothing upstream can act on it.
            if (cancelled || !(err instanceof ResourceEventsStreamError)) return;
            if (!isTerminalStatus(err.status)) return;

            closedStreamRef.current = streamKey;
            // Let the editor learn why: re-reading the document settles the page
            // on its not-found / no-access state, or confirms it is still there.
            if (isDocumentUnavailableStatus(err.status))
              void revalidateReplica(documentDetailResource, documentId);
          },
          onmessage: (ev) => {
            if (!ev.data) return;
            let parsed: {
              actorId?: string;
              data?: {
                expiresAt?: string | null;
                holderId?: string | null;
                ownerId?: string | null;
                rootCommentId?: string;
              };
              type?: string;
            };
            try {
              parsed = JSON.parse(ev.data);
            } catch {
              return;
            }
            // Content and lock mutations are already reflected locally, but comment
            // and like events must reach another window signed in as the same account.
            if (shouldIgnoreResourceEvent(parsed, myUserId)) return;

            if (parsed.type === 'doc.updated') {
              // Re-fetch; DocumentIdMode re-hydrates the editor on the new
              // version when the local editor isn't dirty.
              void revalidateReplica(documentDetailResource, documentId);
            } else if (parsed.type === 'document.commentsChanged') {
              // The replicas are partitioned by the active workspace, so only
              // this document's (and the named thread's) entries are re-read.
              void documentCommentActions.revalidateForCommentEvent({
                documentId,
                rootCommentId: parsed.data?.rootCommentId,
              });
            } else if (parsed.type === 'document.likesChanged') {
              void documentCommentActions.revalidateLikeSummary(documentId);
            } else if (parsed.type === 'lock.changed') {
              // Store the holder verbatim; "locked by other" is derived against
              // the current user/session at read time (usePageLockedByOther).
              setLockState(
                parsed.data?.holderId ?? null,
                parsed.data?.expiresAt ?? null,
                parsed.data?.ownerId ?? null,
              );
            }
          },
          onopen: async (res) => {
            if (res.ok && res.headers.get('content-type')?.includes('text/event-stream')) {
              // Force a fresh peek every time the SSE channel (re)opens. Events
              // dropped during the connect gap — including the holder's
              // `release` broadcast — would otherwise leave the viewer stuck on
              // a stale "X is editing this document" until lease expiry.
              documentService
                .getDocumentLock(documentId, lockOwnerIdRef.current)
                .then((lock) => {
                  if (cancelled) return;
                  setLockState(lock.holderId, lock.expiresAt, lock.ownerId);
                })
                .catch(() => {
                  // Resync is best-effort; the regular lock heartbeat tick will
                  // retry naturally — no need to surface the error.
                });
              return;
            }
            throw new ResourceEventsStreamError(res.status);
          },
          signal: ac.signal,
        },
      ).catch(() => {
        // Swallow — realtime is best-effort; the polling heartbeat is the fallback.
      });
    };

    void start();

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [enabled, documentId, workspaceId, myUserId, setLockState]);
};

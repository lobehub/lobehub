import { createSSEHeaders, createSSEWriter } from '@lobechat/utils/server';
import debug from 'debug';

import { checkAuth } from '@/server/routeHandlers/middleware/auth';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { subscribeResourceEvents } from '@/server/services/resourceEvents';

import { resolveValidWorkspaceIdFromRequest } from '../../_utils/workspace';
import { canReadResource } from '../../resource/events/authorize';

const log = debug('api-route:document:events');

// Long-lived SSE; rely on client auto-reconnect + the lock heartbeat across this boundary.
export const maxDuration = 300;
// ioredis (the event transport) requires the Node runtime, not Edge.
export const runtime = 'nodejs';

const jsonError = (message: string, status: number) =>
  new Response(JSON.stringify({ error: message }), {
    headers: { 'Content-Type': 'application/json' },
    status,
  });

/**
 * Realtime event stream for a single workspace document. Pushes `doc.updated`
 * and `lock.changed` events so an open editor (including pure viewers) syncs
 * near-instantly instead of waiting for the polling heartbeat.
 */
const getDocumentEvents = checkAuth(async (req, { userId, serverDB }) => {
  const documentId = new URL(req.url).searchParams.get('documentId');
  if (!documentId) return jsonError('documentId is required', 400);

  // Access: must be an active member of the (header) workspace...
  const workspaceId = await resolveValidWorkspaceIdFromRequest({ req, serverDB, userId });
  if (!workspaceId) return jsonError('workspace access required', 403);

  const ref = { id: documentId, type: 'document' as const };
  const check = () => canReadResource(ref, { db: serverDB, userId, workspaceId });

  // ...and the document must be readable within that workspace (including restricted-KB guards),
  // so a member can't subscribe to a doc outside their scope or retain a stream once restricted.
  if (!(await check())) return jsonError('document not found', 404);

  let cleanup: (() => void) | undefined;
  const stream = new ReadableStream<string>({
    cancel() {
      cleanup?.();
    },
    start(controller) {
      const writer = createSSEWriter(controller);
      writer.writeConnection(documentId, '$');

      const ac = new AbortController();
      let checkingAccess = false;
      const stop = () => {
        if (ac.signal.aborted) return;
        ac.abort();
        clearInterval(heartbeat);
        req.signal?.removeEventListener('abort', stop);
        try {
          controller.close();
        } catch {
          // The client may already have cancelled or closed the stream.
        }
      };
      cleanup = stop;

      const heartbeat = setInterval(() => {
        if (checkingAccess || ac.signal.aborted) return;
        checkingAccess = true;
        void check()
          .then((allowed) => {
            if (!allowed) return stop();
            if (!ac.signal.aborted) {
              try {
                writer.writeHeartbeat();
              } catch {
                stop();
              }
            }
          })
          .catch((error) => {
            log('closing stream after access revalidation failed %O', error);
            stop();
          })
          .finally(() => {
            checkingAccess = false;
          });
      }, 30_000);

      void subscribeResourceEvents(
        ref,
        (event) => {
          if (ac.signal.aborted) return;
          try {
            writer.writeStreamEvent(event);
          } catch (error) {
            log('failed to write event %O', error);
          }
        },
        ac.signal,
      ).catch((error) => {
        if (!ac.signal.aborted) log('subscription error %O', error);
      });

      if (req.signal?.aborted) return stop();
      req.signal?.addEventListener('abort', stop, { once: true });
    },
  });

  return new Response(stream, { headers: createSSEHeaders() });
});

export const GET = async (...args: Parameters<typeof getDocumentEvents>) =>
  withNoStore(await getDocumentEvents(...args));

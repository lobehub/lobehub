import { createSSEHeaders } from '@lobechat/utils/server';

import { checkAuth } from '@/server/routeHandlers/middleware/auth';
import { withNoStore } from '@/server/routeHandlers/middleware/cacheControl';
import { createResourceEventStream } from '@/server/services/resourceEvents/stream';

import { resolveValidWorkspaceIdFromRequest } from '../../_utils/workspace';
import { canReadResource, parseStreamableRef } from './authorize';

// Long-lived SSE; the client reconnects across this boundary and keeps its fallback poll.
export const maxDuration = 300;
// ioredis (the event transport) requires the Node runtime, not Edge.
export const runtime = 'nodejs';

const jsonError = (message: string, status: number) =>
  new Response(JSON.stringify({ error: message }), {
    headers: { 'Content-Type': 'application/json' },
    status,
  });

/**
 * One resource's change events for any type with a read rule (`./authorize`):
 * `GET /webapi/resource/events?type=<type>&id=<id>`. Opens with `ready { reliable }`; a 404 means
 * the caller cannot read it (or it does not exist) and will keep meaning so until that changes.
 */
const getResourceEvents = checkAuth(async (req, { userId, serverDB }) => {
  const params = new URL(req.url).searchParams;
  const ref = parseStreamableRef(params.get('type'), params.get('id'));
  if (!ref) return jsonError('a streamable type and an id are required', 400);

  const workspaceId = await resolveValidWorkspaceIdFromRequest({ req, serverDB, userId });
  if (!workspaceId) return jsonError('resource not found', 404);

  const check = () => canReadResource(ref, { db: serverDB, userId, workspaceId });
  if (!(await check())) return jsonError('resource not found', 404);

  const ac = new AbortController();
  req.signal?.addEventListener('abort', () => ac.abort(), { once: true });
  const stream = createResourceEventStream({ ref, signal: ac.signal, stillAllowed: check });
  return new Response(stream, { headers: createSSEHeaders() });
});

export const GET = async (...args: Parameters<typeof getResourceEvents>) =>
  withNoStore(await getResourceEvents(...args));

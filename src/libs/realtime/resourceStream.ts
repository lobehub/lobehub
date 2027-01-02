import { fetchEventSource } from '@lobechat/utils/client';

import { createClientHeaders } from '@/services/clientHeaders';

import type { ResourceStreamHandlers, ResourceStreamOpener } from './resourceSource';

/** The SSE message shape `fetchEventSource` hands to `onmessage`. */
interface StreamMessage {
  data: string;
  event: string;
  id: string;
}

const IGNORED_EVENTS = new Set(['connected', 'heartbeat']);

class StreamRefusedError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`resource stream refused: ${status}`);
    this.status = status;
  }
}

const parse = (data: string): Record<string, unknown> | undefined => {
  try {
    const value = JSON.parse(data);
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
};

/** Route one SSE message of `/webapi/resource/events` to the source's handlers. */
export const dispatchResourceStreamMessage = (
  message: StreamMessage,
  handlers: Pick<ResourceStreamHandlers, 'onEvent' | 'onReady'>,
) => {
  if (IGNORED_EVENTS.has(message.event)) return;
  const payload = parse(message.data);
  if (!payload) return;
  if (message.event === 'ready') return handlers.onReady({ reliable: payload.reliable === true });

  const name = message.event || (typeof payload.type === 'string' ? payload.type : '');
  if (!name) return;
  handlers.onEvent(name, {
    actorId: typeof payload.actorId === 'string' ? payload.actorId : undefined,
    data:
      payload.data && typeof payload.data === 'object'
        ? (payload.data as Record<string, unknown>)
        : undefined,
  });
};

const buildHeaders = async (): Promise<Record<string, string>> => {
  // The session travels in the cookie; these add the workspace (X-Workspace-Id) context the tRPC
  // lambda client sends.
  const headers: Record<string, string> = Object.fromEntries(createClientHeaders().entries());
  const { getBusinessTrpcHeaders } = await import('@/business/client/trpc-headers');
  Object.assign(headers, await getBusinessTrpcHeaders());
  return headers;
};

/** Open a resource stream in the browser; `onEnd` fires once, with the status of a refusal. */
export const openResourceStream: ResourceStreamOpener = (url, handlers) => {
  const ac = new AbortController();
  let ended = false;
  const end = (status?: number) => {
    if (ended || ac.signal.aborted) return;
    ended = true;
    handlers.onEnd(status);
  };

  void buildHeaders()
    .then((headers) => {
      if (ac.signal.aborted) return;
      return fetchEventSource(url, {
        credentials: 'include',
        headers,
        onclose: () => end(),
        onerror: (error: unknown) =>
          end(error instanceof StreamRefusedError ? error.status : undefined),
        onmessage: (message) => dispatchResourceStreamMessage(message, handlers),
        onopen: async (response) => {
          if (!response.ok || !response.headers.get('content-type')?.includes('text/event-stream'))
            throw new StreamRefusedError(response.status);
        },
        signal: ac.signal,
      });
    })
    .catch(() => end());

  return () => ac.abort();
};

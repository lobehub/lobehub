import { createSSEWriter } from '@lobechat/utils/server';
import debug from 'debug';

import { isResourceEventsReliable, subscribeResourceEvents } from './index';
import type { ResourceRef } from './types';

export { isResourceEventsReliable } from './index';

const log = debug('lobe-server:resource-events:stream');

const DEFAULT_HEARTBEAT_MS = 30_000;

interface ResourceEventStreamOptions {
  heartbeatMs?: number;
  ref: ResourceRef;
  signal: AbortSignal;
  /** Re-checked before every heartbeat; the stream closes once it resolves false or rejects. */
  stillAllowed?: () => Promise<boolean>;
}

/**
 * An SSE body for one resource: a `ready` event (`{ reliable }`), then every event published to
 * the resource, with heartbeats. Ends when `signal` aborts or access is lost.
 */
export const createResourceEventStream = ({
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  ref,
  signal,
  stillAllowed,
}: ResourceEventStreamOptions): ReadableStream<string> => {
  let stop: (() => void) | undefined;

  return new ReadableStream<string>({
    cancel() {
      stop?.();
    },
    start(controller) {
      const writer = createSSEWriter(controller);
      const ac = new AbortController();
      let checking = false;

      const heartbeat = setInterval(() => {
        if (checking || ac.signal.aborted) return;
        checking = true;
        void (stillAllowed ? stillAllowed() : Promise.resolve(true))
          .then((allowed) => {
            if (!allowed) return stop?.();
            if (!ac.signal.aborted) writer.writeHeartbeat();
          })
          .catch((error) => {
            log('closing %s:%s after the access re-check failed %O', ref.type, ref.id, error);
            stop?.();
          })
          .finally(() => {
            checking = false;
          });
      }, heartbeatMs);

      stop = () => {
        if (ac.signal.aborted) return;
        ac.abort();
        clearInterval(heartbeat);
        signal.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          // The client may already have cancelled the stream.
        }
      };
      const onAbort = () => stop?.();
      if (signal.aborted) return stop();
      signal.addEventListener('abort', onAbort, { once: true });

      writer.writeEvent({ data: { reliable: isResourceEventsReliable() }, event: 'ready' });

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
    },
  });
};

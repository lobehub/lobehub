import { TraceEventType } from '@lobechat/types';

import { type TraceEventBasePayload, type TraceEventPayloads } from '@/types/trace';

import { type TraceClient } from './index';

export type UserTraceEvent = TraceEventPayloads & TraceEventBasePayload;

const MAX_TRACE_ID_LENGTH = 256;

const TRACE_EVENT_TYPES = new Set<string>(Object.values(TraceEventType));

const isOptionalString = (value: unknown, maxLength?: number) =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && (maxLength === undefined || value.length <= maxLength));

/**
 * Validate the body sent by the client before it reaches the trace backend.
 * Returns undefined for anything that is not a well-formed user event.
 */
export const parseUserTraceEvent = (body: unknown): UserTraceEvent | undefined => {
  if (!body || typeof body !== 'object') return;

  const { traceId, eventType, observationId, content, nextContent } = body as Record<
    string,
    unknown
  >;

  if (typeof traceId !== 'string' || !traceId || traceId.length > MAX_TRACE_ID_LENGTH) return;
  if (typeof eventType !== 'string' || !TRACE_EVENT_TYPES.has(eventType)) return;
  if (!isOptionalString(observationId, MAX_TRACE_ID_LENGTH)) return;
  if (typeof content !== 'string') return;

  const base = {
    content,
    observationId: typeof observationId === 'string' && observationId ? observationId : undefined,
    traceId,
  };

  if (eventType === TraceEventType.ModifyMessage) {
    if (typeof nextContent !== 'string') return;

    return { ...base, eventType: TraceEventType.ModifyMessage, nextContent };
  }

  return { ...base, eventType } as UserTraceEvent;
};

/**
 * Record a user feedback event (copy / modify / regenerate ...) on a trace.
 */
export const recordUserTraceEvent = async (traceClient: TraceClient, event: UserTraceEvent) => {
  const eventClient = traceClient.createEvent(event.traceId);
  if (!eventClient) return;

  switch (event.eventType) {
    case TraceEventType.ModifyMessage: {
      eventClient.modifyMessage(event);
      break;
    }

    case TraceEventType.DeleteAndRegenerateMessage: {
      await eventClient.deleteAndRegenerateMessage(event);
      break;
    }

    case TraceEventType.RegenerateMessage: {
      await eventClient.regenerateMessage(event);
      break;
    }

    case TraceEventType.CopyMessage: {
      eventClient.copyMessage(event);
      break;
    }
  }
};

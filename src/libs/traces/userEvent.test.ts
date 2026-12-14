// @vitest-environment node
import { TraceEventType } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { type TraceClient } from './index';
import { parseUserTraceEvent, recordUserTraceEvent } from './userEvent';

describe('parseUserTraceEvent', () => {
  it('accepts a well-formed modify event', () => {
    expect(
      parseUserTraceEvent({
        content: 'a',
        eventType: TraceEventType.ModifyMessage,
        nextContent: 'b',
        observationId: 'obs',
        traceId: 'trace',
      }),
    ).toEqual({
      content: 'a',
      eventType: TraceEventType.ModifyMessage,
      nextContent: 'b',
      observationId: 'obs',
      traceId: 'trace',
    });
  });

  it('accepts a copy event without observation', () => {
    expect(
      parseUserTraceEvent({ content: 'a', eventType: TraceEventType.CopyMessage, traceId: 't' }),
    ).toEqual({
      content: 'a',
      eventType: TraceEventType.CopyMessage,
      observationId: undefined,
      traceId: 't',
    });
  });

  it.each([
    ['non-object body', 'oops'],
    ['missing traceId', { content: 'a', eventType: TraceEventType.CopyMessage }],
    ['non-string traceId', { content: 'a', eventType: TraceEventType.CopyMessage, traceId: 1 }],
    [
      'too long traceId',
      { content: 'a', eventType: TraceEventType.CopyMessage, traceId: 'x'.repeat(300) },
    ],
    ['unknown eventType', { content: 'a', eventType: 'Other', traceId: 't' }],
    ['non-string content', { content: {}, eventType: TraceEventType.CopyMessage, traceId: 't' }],
    [
      'modify without nextContent',
      { content: 'a', eventType: TraceEventType.ModifyMessage, traceId: 't' },
    ],
    [
      'non-string observationId',
      { content: 'a', eventType: TraceEventType.CopyMessage, observationId: 1, traceId: 't' },
    ],
  ])('rejects %s', (_, body) => {
    expect(parseUserTraceEvent(body)).toBeUndefined();
  });
});

describe('recordUserTraceEvent', () => {
  const createClient = (trace?: { observations?: { id: string }[]; userId?: string }) => {
    const eventClient = {
      copyMessage: vi.fn(),
      deleteAndRegenerateMessage: vi.fn(),
      modifyMessage: vi.fn(),
      regenerateMessage: vi.fn(),
    };
    const traceClient = {
      createEvent: vi.fn().mockReturnValue(eventClient),
      fetchUserTrace: vi.fn().mockResolvedValue(trace),
    } as unknown as TraceClient;

    return { eventClient, traceClient };
  };

  it('skips traces that do not belong to the user', async () => {
    const { eventClient, traceClient } = createClient(undefined);

    await recordUserTraceEvent(traceClient, 'user-a', {
      content: 'a',
      eventType: TraceEventType.CopyMessage,
      traceId: 'trace',
    });

    expect(traceClient.fetchUserTrace).toHaveBeenCalledWith('trace', 'user-a');
    expect(traceClient.createEvent).not.toHaveBeenCalled();
    expect(eventClient.copyMessage).not.toHaveBeenCalled();
  });

  it('records the event on the user trace and keeps an observation of that trace', async () => {
    const { eventClient, traceClient } = createClient({
      observations: [{ id: 'obs' }],
      userId: 'user-a',
    });

    await recordUserTraceEvent(traceClient, 'user-a', {
      content: 'a',
      eventType: TraceEventType.ModifyMessage,
      nextContent: 'b',
      observationId: 'obs',
      traceId: 'trace',
    });

    expect(traceClient.createEvent).toHaveBeenCalledWith('trace');
    expect(eventClient.modifyMessage).toHaveBeenCalledWith(
      expect.objectContaining({ nextContent: 'b', observationId: 'obs', traceId: 'trace' }),
    );
  });

  it('drops an observation that is not part of the trace', async () => {
    const { eventClient, traceClient } = createClient({
      observations: [{ id: 'obs' }],
      userId: 'user-a',
    });

    await recordUserTraceEvent(traceClient, 'user-a', {
      content: 'a',
      eventType: TraceEventType.RegenerateMessage,
      observationId: 'other-obs',
      traceId: 'trace',
    });

    expect(eventClient.regenerateMessage).toHaveBeenCalledWith(
      expect.objectContaining({ observationId: undefined, traceId: 'trace' }),
    );
  });
});

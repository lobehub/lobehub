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
  const createClient = (enabled = true) => {
    const eventClient = {
      copyMessage: vi.fn(),
      deleteAndRegenerateMessage: vi.fn(),
      modifyMessage: vi.fn(),
      regenerateMessage: vi.fn(),
    };
    const traceClient = {
      createEvent: vi.fn().mockReturnValue(enabled ? eventClient : undefined),
    } as unknown as TraceClient;

    return { eventClient, traceClient };
  };

  it('dispatches the event to the matching handler', async () => {
    const { eventClient, traceClient } = createClient();
    const event = {
      content: 'a',
      eventType: TraceEventType.ModifyMessage,
      nextContent: 'b',
      observationId: 'obs',
      traceId: 'trace',
    } as const;

    await recordUserTraceEvent(traceClient, event);

    expect(traceClient.createEvent).toHaveBeenCalledWith('trace');
    expect(eventClient.modifyMessage).toHaveBeenCalledWith(event);
    expect(eventClient.copyMessage).not.toHaveBeenCalled();
  });

  it('does nothing when tracing is disabled', async () => {
    const { eventClient, traceClient } = createClient(false);

    await recordUserTraceEvent(traceClient, {
      content: 'a',
      eventType: TraceEventType.CopyMessage,
      traceId: 'trace',
    });

    expect(eventClient.copyMessage).not.toHaveBeenCalled();
  });
});

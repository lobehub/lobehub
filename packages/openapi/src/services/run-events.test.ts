import { describe, expect, it, vi } from 'vitest';

vi.mock('./run.service', () => ({
  toRunToolCall: (tool: any) => ({
    arguments: tool.arguments,
    id: tool.id,
    name: `${tool.identifier}____${tool.apiName}`,
  }),
}));

const { mapJournalEvent, runEventStream } = await import('./run-events');

const ev = (type: string, data: unknown, id: string, stepIndex = 0) =>
  ({ data, id, operationId: 'op-1', stepIndex, timestamp: 1, type }) as any;

const tool = { apiName: 'search', arguments: '{"q":"x"}', id: 'call-1', identifier: 'web' };

describe('mapJournalEvent', () => {
  it('maps tool lifecycle events', () => {
    expect(mapJournalEvent(ev('tool_start', tool, '1-0'), 'op-1')).toEqual([
      expect.objectContaining({
        data: { toolCall: { arguments: '{"q":"x"}', id: 'call-1', name: 'web____search' } },
        id: '1-0',
        type: 'tool_call.started',
      }),
    ]);
    // The executor wraps the call: `{ parentMessageId, toolCalling }`.
    expect(
      mapJournalEvent(
        ev(
          'tool_end',
          {
            isSuccess: true,
            payload: { parentMessageId: 'msg-1', toolCalling: tool },
            result: { content: 'found' },
          },
          '2-0',
        ),
        'op-1',
      )[0],
    ).toMatchObject({
      data: { content: 'found', isSuccess: true, toolCall: { id: 'call-1' } },
      type: 'tool_call.completed',
    });
  });

  it('maps the assistant message end with its tool calls', () => {
    expect(
      mapJournalEvent(
        ev('stream_end', { finalContent: 'hi', toolsCalling: [tool] }, '3-0'),
        'op-1',
      )[0],
    ).toMatchObject({
      data: { content: 'hi', reasoning: null, toolCalls: [{ id: 'call-1' }] },
      type: 'message.completed',
    });
  });

  it('drops internal traffic', () => {
    for (const type of ['message_patch', 'notify_update', 'llm_execute', 'stream_retry'])
      expect(mapJournalEvent(ev(type, {}, '4-0'), 'op-1')).toEqual([]);
    expect(
      mapJournalEvent(ev('stream_chunk', { chunkType: 'tools_calling' }, '4-1'), 'op-1'),
    ).toEqual([]);
  });
});

describe('runEventStream', () => {
  const collect = async (stream: AsyncGenerator<any>) => {
    const out = [];
    for await (const item of stream) out.push(item);
    return out;
  };

  it('stops after a blocked live read loses authorization and never rechecks an empty read', async () => {
    let removed = false;
    const assertVisible = vi.fn(async () => {
      if (removed) throw new Error('no longer visible');
    });
    const readRun = vi.fn().mockResolvedValue({ interventions: [], run: { status: 'running' } });
    const journal = {
      getStreamHistoryPage: vi.fn().mockResolvedValueOnce({
        available: true,
        events: [ev('agent_runtime_init', {}, '1-0')],
        hasMore: false,
        nextCursor: '1-0',
      }),
      readEventsOnce: vi
        .fn()
        .mockResolvedValueOnce({ events: [], lastEventId: '1-0' })
        .mockImplementationOnce(async () => {
          removed = true;
          return {
            events: [ev('stream_chunk', { chunkType: 'text', content: 'withdrawn' }, '2-0')],
            lastEventId: '2-0',
          };
        }),
    };
    const result = await collect(
      runEventStream({
        assertVisible,
        journal,
        readRun,
        runId: 'op-1',
        maxDurationMs: 1000,
        pollMs: 1,
      }),
    );
    expect(result.map((event) => event.type)).toEqual(['run.started']);
    expect(assertVisible).toHaveBeenCalledTimes(2);
    expect(journal.readEventsOnce).toHaveBeenCalledTimes(2);
  });

  it('bounds a large blocking read to the same permission window as replay pages', async () => {
    const assertVisible = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('gone'));
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValueOnce({ available: true, events: [], hasMore: false, nextCursor: '0' }),
      readEventsOnce: vi.fn().mockResolvedValueOnce({
        events: Array.from({ length: 201 }, (_, i) =>
          ev('stream_chunk', { chunkType: 'text', content: String(i) }, i + 1 + '-0'),
        ),
        lastEventId: '201-0',
      }),
    };
    const readRun = vi.fn().mockResolvedValue({ interventions: [], run: { status: 'running' } });
    const events = await collect(
      runEventStream({ assertVisible, journal, readRun, runId: 'op-1', pollMs: 1 }),
    );
    expect(events).toHaveLength(200);
    expect(events.at(-1).id).toBe('200-0');
    expect(assertVisible).toHaveBeenCalledTimes(2);
  });

  it('does not emit the settled result when its source disappears during the last journal check', async () => {
    const assertVisible = vi.fn().mockRejectedValue(new Error('gone'));
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValue({ available: false, events: [], hasMore: false, nextCursor: '0' }),
    };
    const readRun = vi.fn().mockResolvedValue({
      interventions: [],
      run: { result: { content: 'withdrawn' }, status: 'completed' },
    });
    const events = await collect(
      runEventStream({ assertVisible, journal, readRun, runId: 'op-1' }),
    );
    expect(events).toEqual([]);
    expect(journal.getStreamHistoryPage).toHaveBeenCalledTimes(2);
    expect(assertVisible).toHaveBeenCalledTimes(1);
  });

  it('rechecks a page stalled by a slow SSE reader', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(5000);
    try {
      const journal = {
        getStreamHistoryPage: vi.fn().mockResolvedValue({
          available: true,
          events: [
            ev('agent_runtime_init', {}, '1-0'),
            ev('stream_chunk', { chunkType: 'text', content: 'withdrawn' }, '2-0'),
          ],
          hasMore: false,
          nextCursor: '2-0',
        }),
      };
      const assertVisible = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValue(new Error('revoked'));
      const stream = runEventStream({ journal, assertVisible, readRun: vi.fn(), runId: 'op-1' });
      await expect(stream.next()).resolves.toMatchObject({ done: false, value: { id: '1-0' } });
      clock.mockReturnValue(6200);
      await expect(stream.next()).resolves.toMatchObject({ done: true });
      expect(assertVisible).toHaveBeenCalledTimes(2);
      expect(journal.getStreamHistoryPage).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('closes a parked run with its interventions', async () => {
    const journal = {
      getStreamHistoryPage: vi.fn().mockResolvedValueOnce({
        available: true,
        events: [
          ev('agent_runtime_init', {}, '1-0'),
          ev('agent_runtime_end', { reason: 'completed' }, '2-0', 1),
        ],
        hasMore: false,
        nextCursor: '2-0',
      }),
    };
    const intervention = {
      id: 'call-1',
      tool: { apiName: 'run', arguments: '{}', identifier: 'shell' },
      type: 'approval',
    };
    const events = await collect(
      runEventStream({
        assertVisible: vi.fn(),
        journal,
        readRun: async () => ({
          interventions: [intervention as any],
          run: { status: 'waiting_for_human' } as any,
        }),
        runId: 'op-1',
      }),
    );

    expect(events.map((event) => event.type)).toEqual([
      'run.started',
      'intervention.requested',
      'run.waiting',
    ]);
    expect(events[1].data.interventions).toEqual([intervention]);
    expect(events[2]).toMatchObject({
      data: { status: 'waiting_for_human' },
      id: '2-0',
      stepIndex: 1,
    });
  });

  it('keeps following a run whose journal has not started yet', async () => {
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValueOnce({ available: false, events: [], hasMore: false, nextCursor: '0' })
        .mockResolvedValueOnce({
          available: true,
          events: [ev('agent_runtime_end', {}, '5-0')],
          hasMore: false,
          nextCursor: '5-0',
        }),
    };
    const readRun = vi
      .fn()
      .mockResolvedValueOnce({ interventions: [], run: { status: 'queued' } })
      .mockResolvedValue({ interventions: [], run: { status: 'cancelled' } });

    const events = await collect(
      runEventStream({ assertVisible: vi.fn(), journal, pollMs: 1, readRun, runId: 'op-1' }),
    );

    expect(events.map((event) => event.type)).toEqual(['run.cancelled']);
  });

  it('closes from the settled run when the journal has expired', async () => {
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValue({ available: false, events: [], hasMore: false, nextCursor: '9-0' }),
    };
    const events = await collect(
      runEventStream({
        assertVisible: vi.fn(),
        after: '9-0',
        journal,
        readRun: async () => ({
          interventions: [],
          run: { result: { content: 'ok', messageId: 'm' }, status: 'completed' } as any,
        }),
        runId: 'op-1',
      }),
    );

    expect(events).toEqual([
      expect.objectContaining({
        data: { result: { content: 'ok', messageId: 'm' } },
        id: null,
        type: 'run.completed',
      }),
    ]);
  });

  it('keeps following a run parked on server-side async tools until it finishes', async () => {
    let ended = false;
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValueOnce({
          available: true,
          events: [ev('agent_runtime_init', {}, '1-0')],
          hasMore: false,
          nextCursor: '1-0',
        })
        .mockResolvedValue({ available: true, events: [], hasMore: false, nextCursor: '3-0' }),
      readEventsOnce: vi
        .fn()
        .mockResolvedValueOnce({ events: [], lastEventId: '1-0' })
        .mockImplementationOnce(async () => {
          ended = true;
          return {
            events: [
              ev('step_start', { llmCalls: 1 }, '2-0', 1),
              ev('agent_runtime_end', {}, '3-0', 1),
            ],
            lastEventId: '3-0',
          };
        }),
    };
    // Parked on a sub-agent until the journal says the run ended.
    const readRun = vi.fn(async () =>
      ended
        ? { interventions: [], run: { result: null, status: 'completed' } as any }
        : { interventions: [], run: { status: 'waiting_for_async_tool' } as any },
    );

    const events = await collect(
      runEventStream({
        assertVisible: vi.fn(),
        journal,
        pollMs: 1,
        readRun,
        runId: 'op-1',
        statusCheckMs: 0,
      }),
    );

    expect(events.map((event) => event.type)).toEqual([
      'run.started',
      'step.started',
      'run.completed',
    ]);
    // Caught up after the first page, it follows with blocking reads from the last id.
    expect(journal.getStreamHistoryPage).toHaveBeenCalledTimes(1);
    expect(journal.readEventsOnce).toHaveBeenNthCalledWith(1, 'op-1', '1-0', expect.any(Number));
  });

  it('does not read the run while events keep arriving', async () => {
    const journal = {
      getStreamHistoryPage: vi
        .fn()
        .mockResolvedValueOnce({
          available: true,
          events: [ev('agent_runtime_init', {}, '1-0'), ev('step_start', {}, '2-0')],
          hasMore: true,
          nextCursor: '2-0',
        })
        .mockResolvedValueOnce({
          available: true,
          events: [ev('agent_runtime_end', {}, '3-0')],
          hasMore: false,
          nextCursor: '3-0',
        }),
    };
    const readRun = vi.fn().mockResolvedValue({ interventions: [], run: { status: 'cancelled' } });

    await collect(runEventStream({ assertVisible: vi.fn(), journal, readRun, runId: 'op-1' }));

    // Once, for the end event — never as a poll in between.
    expect(readRun).toHaveBeenCalledTimes(1);
  });

  it('never asks the journal to block for 0 ms, which Redis reads as forever', async () => {
    const journal = {
      getStreamHistoryPage: vi.fn().mockResolvedValue({
        available: true,
        events: [],
        hasMore: false,
        nextCursor: '1-0',
      }),
      readEventsOnce: vi.fn().mockResolvedValue({ events: [], lastEventId: '1-0' }),
    };
    const readRun = vi.fn().mockResolvedValue({ interventions: [], run: { status: 'running' } });

    await collect(
      runEventStream({
        assertVisible: vi.fn(),
        after: '1-0',
        followBlockMs: 0,
        journal,
        maxDurationMs: 30,
        pollMs: 1,
        readRun,
        runId: 'op-1',
      }),
    );

    expect(journal.readEventsOnce).toHaveBeenCalled();
    for (const [, , blockMs] of journal.readEventsOnce.mock.calls)
      expect(blockMs).toBeGreaterThan(0);
  });
});

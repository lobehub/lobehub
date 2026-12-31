import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { TurnOpenCall, TurnViewEvent, TurnViewSnapshot } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type TurnClient, TurnRequestError } from '@/services/goAgentRuntime';

import { TurnProjection } from './turnProjection';
import { TurnSubscription } from './turnSubscription';
import { TurnText } from './turnText';

const base: TurnViewSnapshot = {
  epoch: 2,
  generation: 1,
  historyRev: 7,
  messageId: 'm',
  operationId: 'op',
  openCalls: [],
  scope: 'owner',
  status: 'running',
  text: '',
  turnId: 'turn',
  viewSeq: 4,
};
const call: TurnOpenCall = {
  call: { apiName: 'read', arguments: '{}', identifier: 'files' },
  deadline: 1000,
  dispatchId: 'answer/0',
  kind: 'tool_execute',
  toolMessageId: 'tool',
};
const frame = (overrides: Partial<TurnViewEvent> = {}): TurnViewEvent => ({
  baseRev: 7,
  entity: 'turn',
  entityVersion: 2,
  epoch: 2,
  eventId: 'e5',
  generation: 1,
  kind: 'turn.updated',
  payload: { status: 'waiting' },
  scope: 'owner',
  turn: 'turn',
  viewSeq: 5,
  ...overrides,
});
const event = (data: unknown, type: AgentStreamEvent['type'] = 'turn_view'): AgentStreamEvent => ({
  data,
  operationId: 'op',
  stepIndex: 1,
  timestamp: 1,
  type,
});
const start = (llmCallId = 'a') =>
  event({ llmCallId, assistantMessage: { id: 'm' } }, 'stream_start');
const chunk = (content: string, textOffset: number, llmCallId = 'a') =>
  event({ llmCallId, chunkType: 'text', content, textOffset }, 'stream_chunk');

describe('authorized view', () => {
  it.each(['workspace', 'visitor'])('keeps what only the owner sees out of %s views', (scope) => {
    const state = new TurnProjection({
      ...base,
      llmCallId: 'private',
      model: 'm',
      openCalls: [call],
      provider: 'p',
      scope,
    });
    for (const key of ['llmCallId', 'model', 'provider'])
      expect(state.view).not.toHaveProperty(key);
    expect(state.view.openCalls).toEqual([]);
    expect(
      state.apply(frame({ kind: 'history.committed', payload: { historyRev: 8 }, scope })),
    ).toBe(true);
    expect(state.view).toMatchObject({ historyRev: 8, viewSeq: 5 });
  });
  it('applies contiguous events, ignoring duplicate identities, versions and older epochs', () => {
    const state = new TurnProjection(base);
    expect(state.apply(frame())).toBe(true);
    expect(state.view.status).toBe('waiting');
    expect(state.apply(frame({ viewSeq: 6, payload: { status: 'other' }, entityVersion: 3 }))).toBe(
      true,
    );
    expect(
      state.apply(
        frame({ viewSeq: 7, payload: { status: 'older' }, eventId: 'e7', entityVersion: 1 }),
      ),
    ).toBe(true);
    expect(state.apply(frame({ viewSeq: 70, epoch: 1 }))).toBe(true);
    expect(state.view).toMatchObject({ status: 'waiting', viewSeq: 7 });
  });
  it.each([
    { epoch: 3 },
    { baseRev: 8 },
    { scope: 'member' },
    { turn: 'other' },
    { generation: 3 },
    { viewSeq: 6 },
    { payload: {} },
  ])('does not patch across a gap or mismatched base %j', (override) => {
    const state = new TurnProjection(base);
    expect(state.apply(frame(override))).toBe(false);
    expect(state.view).toBe(base);
  });
});

describe('turn subscription', () => {
  afterEach(() => vi.useRealTimers());
  const create = (answered?: boolean) => {
    const client = { view: vi.fn<TurnClient['view']>() };
    const sub = new TurnSubscription(
      'op',
      'topic',
      vi.fn(),
      client as unknown as TurnClient,
      undefined,
      answered,
    );
    return { client, sub };
  };
  it('tells which calls a window has to run, from the stream and from a snapshot', async () => {
    const { client, sub } = create();
    const onToolCall = vi.fn();
    sub.onToolCall = onToolCall;
    const { kind: _, ...sent } = call;
    sub.accept(event(sent, 'tool_execute'));
    sub.accept({ ...event(sent, 'tool_execute'), operationId: 'member' });
    sub.accept(event({ toolCallId: 'incomplete' }, 'tool_execute'));
    expect(onToolCall).toHaveBeenCalledExactlyOnceWith(call);

    client.view.mockResolvedValueOnce({
      ...base,
      openCalls: [
        { ...call, dispatchId: 'answer/1' },
        { ...call, dispatchId: 'answer/2', kind: 'tool_input_required' },
      ],
    });
    sub.refresh();
    await Promise.resolve();
    expect(onToolCall.mock.calls.map(([open]) => open.dispatchId)).toEqual([
      'answer/0',
      'answer/1',
    ]);
    expect(sub.emit).not.toHaveBeenCalled();
    sub.dispose();
  });

  it('reads the view for a call it does not know, and for nothing else', async () => {
    const { client, sub } = create();
    const onToolCall = vi.fn();
    sub.onToolCall = onToolCall;
    const update = (viewSeq: number, openCalls?: unknown) =>
      sub.accept(
        event(
          frame({
            entityVersion: viewSeq,
            eventId: 'e' + viewSeq,
            payload: { openCalls, status: 'running' },
            viewSeq,
          }),
        ),
      );
    const settled = () => new Promise((resolve) => setTimeout(resolve));
    client.view.mockResolvedValueOnce(base);
    sub.refresh();
    await settled();
    update(5);
    await settled();
    expect(client.view).toHaveBeenCalledTimes(1);

    client.view.mockResolvedValueOnce({ ...base, openCalls: [call], viewSeq: 6 });
    update(6, [call.dispatchId]);
    // It is part of the answer that is on its way.
    update(7, [call.dispatchId]);
    await settled();
    expect(client.view).toHaveBeenCalledTimes(2);
    expect(onToolCall.mock.lastCall).toEqual([call]);
    update(8, [call.dispatchId]);
    update(9);
    await settled();
    expect(client.view).toHaveBeenCalledTimes(2);

    // A view without the call is not asked for again.
    client.view.mockResolvedValueOnce({ ...base, viewSeq: 10 });
    update(10, ['answer/1']);
    await settled();
    update(11, ['answer/1']);
    await settled();
    expect(client.view).toHaveBeenCalledTimes(3);
    expect(sub.getSnapshot()).toMatchObject({ openCalls: [], status: 'running', viewSeq: 11 });

    // Unless the view could not be read.
    vi.useFakeTimers();
    client.view.mockRejectedValue(new Error('unavailable'));
    update(12, ['answer/2']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.view).toHaveBeenCalledTimes(8);
    client.view.mockResolvedValue({
      ...base,
      openCalls: [{ ...call, dispatchId: 'answer/2' }],
      viewSeq: 13,
    });
    update(13, ['answer/2']);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.view).toHaveBeenCalledTimes(9);
    expect(onToolCall.mock.lastCall?.[0].dispatchId).toBe('answer/2');
    sub.dispose();
  });

  it('ends the stream when the turn waits for a person, and only then', async () => {
    const { client, sub } = create();
    const onParked = vi.fn();
    sub.onParked = onParked;
    client.view.mockResolvedValueOnce(base).mockResolvedValueOnce({
      ...base,
      status: 'waiting_for_async_tool',
      viewSeq: 5,
    });
    sub.refresh();
    await Promise.resolve();
    // The event does not tell what the turn waits for.
    sub.accept(event(frame()));
    await Promise.resolve();
    expect(client.view).toHaveBeenCalledTimes(2);
    expect(onParked).not.toHaveBeenCalled();

    client.view.mockResolvedValueOnce({ ...base, status: 'waiting_for_human', viewSeq: 5 });
    sub.refresh();
    await Promise.resolve();
    expect(onParked).toHaveBeenCalledOnce();
    sub.dispose();
  });

  it('hands model calls over, also those of a sub-agent, until it ends', () => {
    const { sub } = create();
    const onModelCall = vi.fn();
    const execute = { ...event({ callId: 'child:0' }, 'llm_execute'), operationId: 'child' };
    const cancel = event({ callId: 'child:0' }, 'llm_cancel');
    // Who only watches the run has nothing to do with them.
    sub.accept(execute);
    sub.onModelCall = onModelCall;
    sub.accept(execute);
    sub.accept(cancel);
    expect(onModelCall.mock.calls).toEqual([[execute], [cancel]]);
    expect(sub.emit).not.toHaveBeenCalled();
    sub.dispose();
    sub.accept(execute);
    expect(onModelCall).toHaveBeenCalledTimes(2);
  });

  it('tells once for each wait that the turn waits for a client, and stays', async () => {
    const { client, sub } = create();
    const [onClientWait, onParked] = [vi.fn(), vi.fn()];
    Object.assign(sub, { onClientWait, onParked });
    const waits = { ...base, status: 'waiting_for_client' };
    client.view.mockResolvedValueOnce(waits).mockResolvedValueOnce(waits);
    sub.refresh();
    await Promise.resolve();
    sub.refresh();
    await Promise.resolve();
    expect(onClientWait).toHaveBeenCalledOnce();

    sub.accept(event(frame({ payload: { status: 'running' } })));
    client.view.mockResolvedValueOnce({ ...waits, viewSeq: 6 });
    sub.accept(event(frame({ entityVersion: 3, eventId: 'e6', viewSeq: 6 })));
    await Promise.resolve();
    expect(onClientWait).toHaveBeenCalledTimes(2);
    expect(onParked).not.toHaveBeenCalled();
    sub.dispose();
  });

  it.each([
    { status: 'waiting_for_client', told: 'onClientWait' },
    { status: 'waiting_for_human', told: 'onParked' },
  ])('sees $status after a reload although the gateway repeats older frames', async (wait) => {
    const { client, sub } = create();
    const told = vi.fn();
    Object.assign(sub, { [wait.told]: told });
    // No worker has the turn, so nobody numbers this view.
    client.view.mockResolvedValue({ ...base, status: wait.status, viewSeq: 0 });
    const older = [
      frame({ entityVersion: 1, eventId: 'e1', payload: { status: 'running' }, viewSeq: 1 }),
      frame({ entityVersion: 2, eventId: 'e2', viewSeq: 2 }),
    ];
    sub.refresh();
    sub.accept(event(older[0]));
    await Promise.resolve();
    sub.accept(event(older[1]));
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ status: wait.status });
    expect(told).toHaveBeenCalled();
    expect(client.view).toHaveBeenCalledOnce();
    sub.dispose();
  });

  it('sees that the turn waits when it stops being numbered, and that it goes on', async () => {
    const { client, sub } = create();
    const onClientWait = vi.fn();
    sub.onClientWait = onClientWait;
    client.view
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, status: 'waiting_for_client', viewSeq: 0 })
      .mockResolvedValueOnce({ ...base, epoch: 3, viewSeq: 1 });
    sub.refresh();
    await Promise.resolve();
    sub.accept(event(frame()));
    await Promise.resolve();
    expect(onClientWait).toHaveBeenCalledOnce();

    // Another worker took it.
    const goesOn = { epoch: 3, eventId: 'next', payload: { status: 'running' }, viewSeq: 1 };
    sub.accept(event(frame(goesOn)));
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ epoch: 3, status: 'running', viewSeq: 1 });
    sub.dispose();
  });

  it('waits for a turn that has not noticed its answer yet', async () => {
    const { client, sub } = create(true);
    const onParked = vi.fn();
    sub.onParked = onParked;
    const asked = { ...base, status: 'waiting_for_human' };
    client.view.mockResolvedValueOnce(asked).mockResolvedValueOnce({ ...asked, viewSeq: 6 });
    sub.refresh();
    await Promise.resolve();
    expect(onParked).not.toHaveBeenCalled();

    sub.accept(event(frame({ payload: { status: 'running' } })));
    expect(onParked).not.toHaveBeenCalled();
    // It asks once more.
    sub.accept(event(frame({ entityVersion: 3, eventId: 'e6', viewSeq: 6 })));
    await Promise.resolve();
    expect(onParked).toHaveBeenCalledOnce();
    sub.dispose();
  });

  it('takes the view of a waiting turn although it no longer names its revision', async () => {
    const { client, sub } = create();
    client.view
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, historyRev: 2, status: 'waiting_for_human', viewSeq: 5 });
    sub.refresh();
    await Promise.resolve();
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ status: 'waiting_for_human', viewSeq: 5 });
    sub.dispose();
  });

  it('subscribes before reading and replays buffered frames over the authorized snapshot', async () => {
    const { client, sub } = create();
    client.view.mockResolvedValueOnce(base);
    sub.refresh();
    sub.accept(event(frame()));
    expect(sub.getSnapshot()).toBeUndefined();
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ status: 'waiting', viewSeq: 5 });
    expect(client.view).toHaveBeenCalledTimes(1);
    sub.dispose();
  });
  it('uses a new base on a gap and refuses frames of another scope', async () => {
    const { client, sub } = create();
    client.view
      .mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, viewSeq: 9, scope: 'member' });
    sub.refresh();
    await Promise.resolve();
    sub.accept(event(frame({ viewSeq: 10 })));
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ status: 'running', viewSeq: 9, scope: 'member' });
    sub.dispose();
  });
  it('discards private state on authorization loss or teardown', async () => {
    const { client, sub } = create();
    client.view.mockResolvedValueOnce(base).mockRejectedValueOnce(new TurnRequestError(403));
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toBeDefined();
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toBeUndefined();
    client.view.mockResolvedValueOnce(base);
    sub.refresh();
    sub.dispose();
    expect(client.view.mock.calls[2][1]?.aborted).toBe(true);
    await Promise.resolve();
    expect(sub.getSnapshot()).toBeUndefined();
  });
  it('immediately clears owner data when a more restricted scope has an older revision', async () => {
    const { client, sub } = create();
    client.view
      .mockResolvedValueOnce({ ...base, llmCallId: 'private' })
      .mockResolvedValueOnce({ ...base, epoch: 1, historyRev: 6, scope: 'workspace' });
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()?.llmCallId).toBe('private');
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ historyRev: 6, scope: 'workspace' });
    expect(sub.getSnapshot()?.llmCallId).toBeUndefined();
    sub.dispose();
  });
  describe('that shows a request before the stream gets to it', () => {
    const shown = { ...base, llmCallId: 'b', text: 'new' };
    const texts = (sub: TurnSubscription) =>
      vi
        .mocked(sub.emit)
        .mock.calls.map(([{ data, type }]) =>
          type === 'stream_start' ? data.llmCallId : data.content,
        );
    const join = async () => {
      const { client, sub } = create();
      client.view.mockResolvedValue(shown);
      sub.connected();
      await Promise.resolve();
      return { client, sub };
    };

    it('stays there while earlier requests are replayed', async () => {
      const { client, sub } = await join();
      for (const sent of [start('a'), chunk('old', 0), start('b'), chunk('new', 0, 'b')])
        sub.accept(sent);
      sub.accept(chunk(' answer', 3, 'b'));
      expect(texts(sub)).toEqual(['b', 'new', ' answer']);
      client.view.mockResolvedValue({ ...shown, text: 'new answer.' });
      sub.refresh();
      await Promise.resolve();
      expect(texts(sub).slice(3)).toEqual(['new answer.']);
      // The next request comes after it.
      sub.accept(start('c'));
      sub.accept(chunk('old', 11, 'b'));
      sub.accept(chunk('third', 0, 'c'));
      expect(texts(sub).slice(4)).toEqual(['c', 'third']);
      sub.dispose();
    });

    it('goes on with the next one when its start is no longer replayed', async () => {
      const { sub } = await join();
      sub.accept(chunk('ew answer', 1, 'b'));
      sub.replayed();
      sub.accept(start('c'));
      sub.accept(chunk('third', 0, 'c'));
      expect(texts(sub)).toEqual(['b', 'new', ' answer', 'c', 'third']);
      sub.dispose();
    });

    it('goes back to it when the stream was only late', async () => {
      const { sub } = await join();
      sub.replayed();
      for (const sent of [start('a'), chunk('old', 0), start('b'), chunk('new', 0, 'b')])
        sub.accept(sent);
      expect(texts(sub)).toEqual(['b', 'new', 'a', 'old', 'b', 'new']);
      sub.dispose();
    });
  });

  it('shows the model of the request that runs', async () => {
    const { client, sub } = create();
    const listener = vi.fn();
    sub.subscribe(listener);
    client.view.mockResolvedValue({
      ...base,
      llmCallId: 'b',
      model: 'old',
      provider: 'p',
      text: 'x',
    });
    sub.connected();
    await Promise.resolve();
    listener.mockClear();
    const begin = (llmCallId: string, model: string) =>
      sub.accept(
        event(
          { assistantMessage: { id: 'm' }, llmCallId, model, provider: 'other' },
          'stream_start',
        ),
      );
    begin('a', 'replayed');
    expect(sub.getSnapshot()).toMatchObject({ model: 'old', provider: 'p' });
    expect(listener).not.toHaveBeenCalled();
    begin('b', 'old');
    sub.replayed();

    begin('c', 'new');
    expect(sub.getSnapshot()).toMatchObject({ model: 'new', provider: 'other' });
    expect(listener).toHaveBeenCalled();
    // A read that began before the request does not bring the old one back.
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ model: 'new', provider: 'other' });
    sub.dispose();
  });

  it('shows a silent model to a window that was away, and that it answers again', async () => {
    const { client, sub } = create();
    const modelWait = {
      at: 121,
      elapsedMs: 120,
      llmCallId: 'a',
      since: 1,
      state: 'stream_idle' as const,
    };
    const news = (data: object) => event({ modelWait: data, phase: 'model_wait' }, 'step_complete');
    const told = () =>
      vi
        .mocked(sub.emit)
        .mock.calls.map(([{ data }]) => data)
        .filter(({ phase }) => phase === 'model_wait')
        .map((data) => data.modelWait);

    // After the text, which a start of the request comes with.
    client.view.mockResolvedValueOnce({ ...base, llmCallId: 'a', modelWait, text: 'So' });
    sub.connected();
    await vi.waitFor(() => expect(told()).toEqual([modelWait]));
    // What is made up from the view is of no moment, so it does not look newer than the notice.
    expect(vi.mocked(sub.emit).mock.calls.map(([{ timestamp }]) => timestamp)).toEqual([0, 0, 121]);

    // The next view has none, so it is over. The gateway only replays an older one.
    sub.accept(news({ ...modelWait, at: 100 }));
    client.view.mockResolvedValueOnce({ ...base, llmCallId: 'a', text: 'So' });
    sub.connected();
    await vi.waitFor(() => expect(told()).toHaveLength(3));
    expect(told()[2]).toMatchObject({ at: 122, state: 'resumed' });

    // A notice that came over the stream, and then a gap in which the model went on.
    sub.accept(news({ ...modelWait, at: 500 }));
    client.view.mockResolvedValueOnce({ ...base, llmCallId: 'a', text: 'So' });
    sub.connected();
    await vi.waitFor(() => expect(told()).toHaveLength(5));
    expect(told()[4]).toMatchObject({ at: 501, state: 'resumed' });

    // One that comes while the view is read is newer than the view.
    let read = (_: TurnViewSnapshot) => {};
    client.view.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
    sub.connected();
    sub.accept(news({ ...modelWait, at: 900 }));
    read({ ...base, llmCallId: 'a', text: 'So' });
    await new Promise((resolve) => setTimeout(resolve));
    expect(told()).toHaveLength(6);
    expect(told()[5]).toMatchObject({ at: 900, state: 'stream_idle' });

    // So is one that comes while a view with an older notice is read.
    client.view.mockReturnValueOnce(new Promise((resolve) => (read = resolve)));
    sub.connected();
    sub.accept(news({ ...modelWait, at: 950 }));
    read({ ...base, llmCallId: 'a', modelWait: { ...modelWait, at: 900 }, text: 'So' });
    await vi.waitFor(() => expect(told()).toHaveLength(8));
    client.view.mockResolvedValueOnce({ ...base, llmCallId: 'a', text: 'So' });
    sub.connected();
    await vi.waitFor(() => expect(told()).toHaveLength(9));
    expect(told()[8]).toMatchObject({ at: 951, state: 'resumed' });
    sub.dispose();
  });

  it('does not poll an idle or abandoned view', async () => {
    vi.useFakeTimers();
    const { client, sub } = create();
    client.view.mockRejectedValue(new Error('unavailable'));
    sub.refresh();
    await vi.advanceTimersByTimeAsync(300);
    expect(client.view).toHaveBeenCalledTimes(2);
    sub.dispose();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(client.view).toHaveBeenCalledTimes(2);
  });
});

describe('stream and snapshot UTF-8 reconciliation', () => {
  it('recovers the shared answer without the private name of a model request', () => {
    const emit = vi.fn();
    const text = new TurnText();
    const shared = { ...base, scope: 'workspace' as const, text: '共享内容' };
    text.seed(shared, emit);
    text.seed(shared, emit);
    text.seed({ ...shared, viewSeq: 6, text: '新结果' }, emit);
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual([
      'stream_start',
      'stream_chunk',
      'stream_chunk',
    ]);
    expect(emit.mock.calls[1][0].data).toMatchObject({
      messageId: 'm',
      snapshotMode: 'replace',
      content: '共享内容',
      snapshotSeq: 1,
    });
    expect(emit.mock.calls[2][0].data).toMatchObject({ content: '新结果', snapshotSeq: 2 });
    expect(JSON.stringify(emit.mock.calls)).not.toContain('llmCallId');
  });
  it.each([
    ['😀tail', 2],
    ['中tail', -1],
    ['bad', 4.5],
    ['\uD800', 3],
  ] as const)(
    'requests repair instead of emitting an invalid fragment %s at %i',
    (text, offset) => {
      const cursor = new TurnText();
      const emit = vi.fn();
      cursor.seed({ ...base, llmCallId: 'a', text: '中' }, emit);
      expect(cursor.forward(chunk(text, offset), emit)).toBe(false);
      expect(emit).toHaveBeenCalledTimes(2);
      expect(cursor.forward(chunk('😀tail', 3), emit)).toBe(true);
      expect(emit.mock.calls[2][0].data.content).toBe('😀tail');
    },
  );
  it('clips overlap, deduplicates replayed prefixes and rejects stale requests', () => {
    const cursor = new TurnText(),
      emit = vi.fn();
    cursor.seed({ ...base, llmCallId: 'a', text: '中😀' }, emit);
    cursor.forward(start(), emit);
    cursor.forward(chunk('中', 0), emit);
    cursor.forward(chunk('😀tail', 3), emit);
    expect(cursor.forward(chunk('later', 17), emit)).toBe(false);
    cursor.forward(start('b'), emit);
    cursor.forward(chunk('old', 11), emit);
    cursor.forward(chunk('next', 0, 'b'), emit);
    expect(emit.mock.calls.map(([e]) => e.data.content ?? e.type)).toEqual([
      'stream_start',
      '中😀',
      'tail',
      'stream_start',
      'next',
    ]);
  });
  it('never replaces streamed text with an older snapshot', () => {
    const cursor = new TurnText(),
      emit = vi.fn();
    cursor.forward(start(), emit);
    cursor.forward(chunk('complete', 0), emit);
    cursor.seed({ ...base, llmCallId: 'a', text: 'comp' }, emit);
    expect(emit).toHaveBeenCalledTimes(2);
  });
});

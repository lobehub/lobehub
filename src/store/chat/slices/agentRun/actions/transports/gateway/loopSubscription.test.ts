import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { LoopAction, LoopViewEvent, LoopViewSnapshot } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type LoopClient, LoopRequestError } from '@/services/agentLoop';

import { LoopProjection } from './loopProjection';
import { LoopSubscription } from './loopSubscription';
import { LoopText } from './loopText';

const base: LoopViewSnapshot = {
  epoch: 2,
  generation: 1,
  historyRev: 7,
  messageId: 'm',
  operationId: 'op',
  pendingActions: [],
  scope: 'owner',
  status: 'running',
  text: '',
  turnId: 'turn',
  viewSeq: 4,
};
const frame = (overrides: Partial<LoopViewEvent> = {}): LoopViewEvent => ({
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
const event = (data: unknown, type: AgentStreamEvent['type'] = 'loop_view'): AgentStreamEvent => ({
  data,
  operationId: 'op',
  stepIndex: 1,
  timestamp: 1,
  type,
});
const start = (attemptId = 'a') =>
  event({ attemptId, assistantMessage: { id: 'm' } }, 'stream_start');
const chunk = (content: string, textOffset: number, attemptId = 'a') =>
  event({ attemptId, chunkType: 'text', content, textOffset }, 'stream_chunk');

const proposal: LoopAction = {
  actionId: 'local',
  argsDigest: '1'.repeat(64),
  arguments: '{"path":"note.txt"}',
  callId: 'call',
  deadlineMs: 1000,
  executor: 'device',
  name: 'lobe-local-system____readFile',
  status: 'pending',
  target: 'device1',
  version: 1,
};
const parked: LoopViewSnapshot = {
  ...base,
  pendingActions: [{ ...proposal, workingDirectory: '/approved' }],
  status: 'parked',
  viewSeq: 0,
};

describe('authorized view', () => {
  it('keeps progress on an older action update and ignores it after settlement', () => {
    const active: LoopAction = { ...proposal, status: 'claimed', version: 18 };
    const state = new LoopProjection({ ...base, pendingActions: [active] });
    const update = (version: number, payload: LoopAction | { message: string }) => {
      const viewSeq = state.view.viewSeq + 1;
      return state.apply(
        frame({
          entity: active.actionId,
          entityVersion: version,
          eventId: 'event-' + viewSeq,
          kind: 'message' in payload ? 'action.progress' : 'action.updated',
          payload,
          viewSeq,
        }),
      );
    };
    expect(update(9, { message: 'nine' })).toBe(true);
    expect(update(7, { message: 'seven' })).toBe(true);
    expect(update(17, { ...active, version: 17 })).toBe(true);
    expect(state.view.progress?.get(active.actionId)).toBe('nine');
    expect(update(19, { ...active, status: 'completed', version: 19 })).toBe(true);
    expect(update(20, { message: 'late' })).toBe(true);
    expect(state.view.progress?.has(active.actionId)).toBe(false);
    expect(state.view.pendingActions).toMatchObject([{ status: 'completed', version: 19 }]);
    expect(state.view.viewSeq).toBe(9);
  });
  it.each(['completed', 'failed', 'cancelled', 'rejected', 'expired', 'unknown'] as const)(
    'does not restore progress over a %s snapshot',
    (status) => {
      const state = new LoopProjection({ ...base, pendingActions: [{ ...proposal, status }] });
      expect(
        state.apply(
          frame({
            entity: proposal.actionId,
            kind: 'action.progress',
            payload: { actionId: proposal.actionId, message: 'late' },
          }),
        ),
      ).toBe(true);
      expect(state.view.progress?.get(proposal.actionId)).toBeUndefined();
      expect(state.view.viewSeq).toBe(5);
    },
  );
  it('refuses directory details from a different owner view or proposal', () => {
    const state = new LoopProjection({ ...base, pendingActions: [proposal] });
    for (const other of [
      { operationId: 'another' },
      { turnId: 'other' },
      { scope: 'workspace' },
      { generation: 0 },
      { epoch: 1 },
      { historyRev: 6 },
    ]) {
      expect(state.confirmDirectories({ ...parked, ...other })).toBe(false);
    }
    const differences: Partial<LoopAction>[] = [
      { actionId: 'other' },
      { callId: 'other' },
      { argsDigest: 'a'.repeat(64) },
      { arguments: '{}' },
      { executor: 'browser' },
      { name: 'other' },
      { status: 'approved' },
      { deadlineMs: 999 },
      { target: 'device2' },
      { version: 2 },
      { workingDirectory: undefined },
    ];
    for (const other of differences) {
      const action = { ...proposal, workingDirectory: '/hidden', ...other };
      expect(state.confirmDirectories({ ...parked, pendingActions: [action] })).toBe(false);
    }
    expect(state.view.pendingActions).toEqual([proposal]);
    expect(state.confirmDirectories(parked)).toBe(true);
    const changed = { ...proposal, workingDirectory: '/other' };
    expect(state.confirmDirectories({ ...parked, pendingActions: [changed] })).toBe(false);
    expect(state.view.pendingActions[0].workingDirectory).toBe('/approved');
  });
  it('distinguishes an explicit device default from an unconfirmed directory', () => {
    const state = new LoopProjection({ ...base, pendingActions: [proposal] });
    const action = { ...proposal, workingDirectory: null };
    expect(state.confirmDirectories({ ...parked, pendingActions: [action] })).toBe(true);
    expect(state.view.pendingActions[0].workingDirectory).toBeNull();
    expect(state.confirmDirectories(parked)).toBe(false);
  });
  it('accepts a file revision only from the matching authorized owner read', () => {
    const state = new LoopProjection(base);
    const action = { ...proposal, name: 'lobe-local-system____writeFile' };
    const confirmed = { ...action, workingDirectory: '/approved', resourceVersion: 'e'.repeat(64) };
    expect(state.apply(frame({ kind: 'action.updated', payload: confirmed }))).toBe(true);
    expect(state.view.pendingActions).toEqual([action]);
    expect(
      state.confirmDirectories({
        ...parked,
        pendingActions: [{ ...action, workingDirectory: '/approved' }],
      }),
    ).toBe(true);
    expect(
      state.confirmDirectories({
        ...parked,
        pendingActions: [{ ...confirmed, workingDirectory: '/other' }],
      }),
    ).toBe(false);
    expect(state.confirmDirectories({ ...parked, pendingActions: [confirmed] })).toBe(true);
    expect(
      state.confirmDirectories({
        ...parked,
        pendingActions: [{ ...confirmed, resourceVersion: 'f'.repeat(64) }],
      }),
    ).toBe(false);
    expect(state.view.pendingActions).toEqual([confirmed]);
  });
  it.each(['workspace', 'visitor'])(
    'keeps owner-only details out of %s snapshots and events',
    (scope) => {
      const context = {
        estimated: false,
        input: 721,
        model: 'personal',
        provider: 'personal',
        remaining: 19,
        reserved: 10,
        sections: [],
        usage: { costMicros: 8 },
        window: 750,
      };
      const state = new LoopProjection({
        ...base,
        attemptId: 'private',
        context,
        pendingFollowUp: true,
        scope,
        successorTurnId: 'private',
      });
      expect(state.view).not.toHaveProperty('context');
      expect(state.view).not.toHaveProperty('attemptId');
      expect(state.view).not.toHaveProperty('pendingFollowUp');
      expect(state.view).not.toHaveProperty('successorTurnId');
      expect(state.apply(frame({ kind: 'context.updated', payload: context, scope }))).toBe(true);
      expect(
        state.apply(
          frame({
            eventId: 'e6',
            kind: 'history.committed',
            payload: scope === 'workspace' ? { historyRev: 8 } : { historyRev: 8, pendingCount: 2 },
            scope,
            viewSeq: 6,
          }),
        ),
      ).toBe(true);
      expect(state.view).toMatchObject({ historyRev: 8, viewSeq: 6 });
      expect(state.view).not.toHaveProperty('context');
      expect(state.view.pendingCount).toBeUndefined();
    },
  );
  it('advances the projection on applied commands without confusing command and view sequence', () => {
    const state = new LoopProjection(base);
    const command = { commandId: 'cmd-a', seq: 37, kind: 'steer' };
    expect(state.apply(frame({ kind: 'command.applied', payload: command }))).toBe(true);
    expect(state.view).toMatchObject({ lastCommand: command, viewSeq: 5 });
    expect(state.apply(frame({ eventId: 'e6', entityVersion: 3, viewSeq: 6 }))).toBe(true);
    expect(state.view.status).toBe('waiting');
  });
  it('keeps the committed action count independent of incoming commands', () => {
    const state = new LoopProjection(base);
    expect(
      state.apply(
        frame({ kind: 'history.committed', payload: { historyRev: 8, pendingCount: 2 } }),
      ),
    ).toBe(true);
    expect(
      state.apply(
        frame({
          kind: 'command.applied',
          baseRev: 8,
          viewSeq: 6,
          eventId: 'e6',
          payload: { commandId: 'c', seq: 21, kind: 'followUp' },
        }),
      ),
    ).toBe(true);
    expect(state.view).toMatchObject({ pendingCount: 2, pendingFollowUp: true });
  });
  it('applies contiguous events, ignoring duplicate identities, versions and older epochs', () => {
    const state = new LoopProjection(base);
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
    const state = new LoopProjection(base);
    expect(state.apply(frame(override))).toBe(false);
    expect(state.view).toBe(base);
  });
  it('updates actions and context without mutating the base', () => {
    const state = new LoopProjection(base);
    const action = {
      actionId: 'x',
      callId: 'c',
      version: 2,
      argsDigest: '0'.repeat(64),
      name: 'tool',
      arguments: '{}',
      status: 'pending',
      executor: 'browser',
      target: 'tab',
      deadlineMs: 400,
    };
    const context = {
      provider: 'a',
      model: 'm',
      window: 1024,
      input: 20,
      reserved: 10,
      remaining: 994,
      estimated: true,
      sections: [],
    };
    expect(
      state.apply(
        frame({
          entity: 'x',
          kind: 'action.updated',
          payload: { ...action, workingDirectory: '/unconfirmed' },
        }),
      ),
    ).toBe(true);
    expect(state.view.pendingActions).toEqual([action]);
    expect(
      state.apply(
        frame({
          entity: 'x',
          kind: 'action.progress',
          payload: { percent: 28 },
          eventId: 'e6',
          viewSeq: 6,
        }),
      ),
    ).toBe(true);
    expect(state.view.progress?.get('x')).toBe('28%');
    expect(
      state.apply(
        frame({
          entity: 'model',
          kind: 'context.updated',
          payload: context,
          eventId: 'e7',
          viewSeq: 7,
        }),
      ),
    ).toBe(true);
    expect(
      state.apply(
        frame({
          entity: 'history',
          kind: 'history.committed',
          payload: { historyRev: 8, pendingCount: 1 },
          eventId: 'e8',
          viewSeq: 8,
        }),
      ),
    ).toBe(true);
    expect(state.view).toMatchObject({
      context,
      historyRev: 8,
      pendingActions: [action],
      pendingCount: 1,
    });
    expect(base.pendingActions).toEqual([]);
  });
});

describe('loop subscription', () => {
  afterEach(() => vi.useRealTimers());
  const create = () => {
    const client = { view: vi.fn<LoopClient['view']>() };
    const sub = new LoopSubscription('op', 'topic', vi.fn(), client as unknown as LoopClient);
    return { client, sub };
  };
  it.each([0, 5])(
    'fills the owner directory at parked cursor %i without regressing the stream',
    async (viewSeq) => {
      vi.useFakeTimers();
      const { client, sub } = create();
      client.view
        .mockResolvedValueOnce({ ...base, text: 'newer' })
        .mockResolvedValueOnce({ ...parked, viewSeq });
      sub.refresh();
      await Promise.resolve();
      sub.accept(event(frame({ kind: 'action.updated', payload: proposal })));
      expect(sub.getSnapshot()?.pendingActions[0].workingDirectory).toBeUndefined();
      sub.refresh();
      await Promise.resolve();
      expect(sub.getSnapshot()?.pendingActions).toEqual(parked.pendingActions);
      expect(sub.getSnapshot()?.viewSeq).toBe(5);
      if (!viewSeq) expect(sub.getSnapshot()?.text).toBe('newer');
      await vi.advanceTimersByTimeAsync(5000);
      expect(client.view).toHaveBeenCalledTimes(2);
      sub.dispose();
    },
  );
  it('replays an action change received while reading the parked owner snapshot', async () => {
    const { client, sub } = create();
    client.view
      .mockResolvedValueOnce({ ...base, pendingActions: [proposal] })
      .mockResolvedValueOnce(parked);
    sub.refresh();
    await Promise.resolve();
    sub.refresh();
    const next = { ...proposal, version: 2, status: 'approved' };
    sub.accept(event(frame({ kind: 'action.updated', payload: next })));
    await Promise.resolve();
    expect(sub.getSnapshot()?.pendingActions).toEqual([next]);
    expect(sub.getSnapshot()?.viewSeq).toBe(5);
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
    client.view.mockResolvedValueOnce(base).mockRejectedValueOnce(new LoopRequestError(403));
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
      .mockResolvedValueOnce({ ...base, attemptId: 'private', pendingFollowUp: true })
      .mockResolvedValueOnce({ ...base, epoch: 1, historyRev: 6, scope: 'workspace' });
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()?.attemptId).toBe('private');
    sub.refresh();
    await Promise.resolve();
    expect(sub.getSnapshot()).toMatchObject({ historyRev: 6, scope: 'workspace' });
    expect(sub.getSnapshot()?.attemptId).toBeUndefined();
    expect(sub.getSnapshot()?.pendingFollowUp).toBeUndefined();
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
  it('recovers the shared answer without a private attempt identifier', () => {
    const emit = vi.fn();
    const text = new LoopText();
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
    expect(JSON.stringify(emit.mock.calls)).not.toContain('attemptId');
  });
  it.each([
    ['😀tail', 2],
    ['中tail', -1],
    ['bad', 4.5],
    ['\uD800', 3],
  ] as const)(
    'requests repair instead of emitting an invalid fragment %s at %i',
    (text, offset) => {
      const cursor = new LoopText();
      const emit = vi.fn();
      cursor.seed({ ...base, attemptId: 'a', text: '中' }, emit);
      expect(cursor.forward(chunk(text, offset), emit)).toBe(false);
      expect(emit).toHaveBeenCalledTimes(2);
      expect(cursor.forward(chunk('😀tail', 3), emit)).toBe(true);
      expect(emit.mock.calls[2][0].data.content).toBe('😀tail');
    },
  );
  it('clips overlap, deduplicates replayed prefixes and rejects stale attempts', () => {
    const cursor = new LoopText(),
      emit = vi.fn();
    cursor.seed({ ...base, attemptId: 'a', text: '中😀' }, emit);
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
    const cursor = new LoopText(),
      emit = vi.fn();
    cursor.forward(start(), emit);
    cursor.forward(chunk('complete', 0), emit);
    cursor.seed({ ...base, attemptId: 'a', text: 'comp' }, emit);
    expect(emit).toHaveBeenCalledTimes(2);
  });
});

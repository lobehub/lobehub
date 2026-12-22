import type { LoopAction } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PendingLoopAction } from '@/services/agentLoop';

import {
  actionLabel,
  loopForTopic,
  reconcileApprovals,
  sendLoopText,
  useLiveActions,
  useWorkingToolRefresh,
} from './loopRun';

describe('approval presentation', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const action = (delay: number, status: LoopAction['status'] = 'pending') =>
    ({ deadlineMs: Date.now() + delay, status }) as LoopAction;

  it('drops only the duplicate target prefix from the displayed name', () => {
    expect(actionLabel({ name: 'skills____list', target: 'skills' })).toBe('list');
    expect(actionLabel({ name: 'skills____list', target: 'desktop' })).toBe('skills____list');
    expect(actionLabel({ name: 'skills____', target: 'skills' })).toBe('skills____');
  });

  it('expires a parked approval and its last container without another event', () => {
    vi.useFakeTimers();
    const first = action(10);
    const last = action(25);
    const list = [first, action(-1), action(50, 'completed'), last];
    const { result, unmount } = renderHook(() => useLiveActions(list));
    expect(result.current).toEqual([first, last]);
    act(() => void vi.advanceTimersByTime(10));
    expect(result.current).toEqual([last]);
    act(() => void vi.advanceTimersByTime(15));
    expect(result.current).toEqual([]);
    unmount();
  });

  it('backs off only while a claimed MCP tool is working and stops during private input or after expiry', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const task = { ...action(8500, 'claimed'), executor: 'mcp', actionId: 'id' };
    const { rerender, unmount } = renderHook(
      (list: LoopAction[]) => useWorkingToolRefresh(list, refresh),
      { initialProps: [task] },
    );
    act(() => void vi.advanceTimersByTime(3000));
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender([{ ...task, inputRequired: true }]);
    act(() => void vi.advanceTimersByTime(1600));
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender([
      { ...task, executor: 'code' },
      { ...action(1100), parentActionId: 'id' },
    ]);
    act(() => void vi.advanceTimersByTime(1200));
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender([task]);
    act(() => void vi.advanceTimersByTime(6000));
    expect(refresh).toHaveBeenCalledTimes(3);
    unmount();
  });

  it('refreshes a new device action immediately and stops at the confirmed directory', () => {
    vi.useFakeTimers();
    const refresh = vi.fn();
    const item = {
      ...action(6000),
      executor: 'device',
      name: 'lobe-local-system____readFile____builtin',
    };
    const { rerender, unmount } = renderHook(
      (list: LoopAction[]) => useWorkingToolRefresh(list, refresh),
      {
        initialProps: [item],
      },
    );
    expect(refresh).toHaveBeenCalledOnce();
    act(() => void vi.advanceTimersByTime(1100));
    expect(refresh).toHaveBeenCalledTimes(2);
    rerender([{ ...item, workingDirectory: null }]);
    act(() => void vi.advanceTimersByTime(3000));
    expect(refresh).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('reschedules long deadlines, preserves progress, and clears on navigation', () => {
    vi.useFakeTimers();
    const far = action(2_147_483_660);
    const progress = action(1, 'claimed');
    const { result, rerender, unmount } = renderHook((list: LoopAction[]) => useLiveActions(list), {
      initialProps: [far, progress],
    });
    act(() => void vi.advanceTimersByTime(2_147_483_647));
    expect(result.current).toEqual([far, progress]);
    act(() => void vi.advanceTimersByTime(13));
    expect(result.current).toEqual([progress]);
    rerender([action(30)]);
    expect(vi.getTimerCount()).toBe(1);
    rerender([]);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });
});

const setup = () => {
  const view = { turnId: 'turn', generation: 1, scope: 'owner' };
  const command = vi.fn();
  const refresh = vi.fn();
  const loop = { client: { command }, getSnapshot: () => view, refresh } as unknown as Parameters<
    typeof sendLoopText
  >[0];
  return { command, loop, refresh, view };
};

describe('live composer commands', () => {
  it('follows a settled approval once across tabs and excludes current, pending or expired decisions', () => {
    const entry = (operationId: string, actionId: string, offset = 10000) =>
      ({
        operationId,
        action: { actionId, deadlineMs: Date.now() + offset, status: 'pending' },
      }) as PendingLoopAction;
    const pending = entry('open', 'x');
    const before = [
      entry('approved', 'a'),
      entry('approved', 'b'),
      pending,
      entry('expired', 'z', -1),
      entry('active', 'y'),
    ];
    expect([...reconcileApprovals(before, [pending], 'active').resolved]).toEqual(['approved']);
    expect([...reconcileApprovals(undefined, [pending], 'active').resolved]).toEqual([]);
  });
  it('keeps the pending snapshot until an explicit empty page confirms resolution', () => {
    const pending = [
      {
        operationId: 'parked',
        action: { actionId: 'a', deadlineMs: Date.now() + 10_000, status: 'pending' },
      } as PendingLoopAction,
    ];
    const missing = reconcileApprovals(pending, undefined);
    expect(missing.next).toBe(pending);
    expect(missing.resolved.size).toBe(0);
    const settled = reconcileApprovals(missing.next, []);
    expect(settled.next).toEqual([]);
    expect([...settled.resolved]).toEqual(['parked']);
    expect(reconcileApprovals(settled.next, []).resolved.size).toBe(0);
  });
  it.each(['mcp', 'code'])(
    'follows a parked %s task only after its final input round',
    (executor) => {
      const entry = (inputRequired: boolean) =>
        ({
          operationId: 'parked',
          action: {
            actionId: 'job',
            deadlineMs: Date.now() + 10_000,
            executor,
            inputRequired,
            status: 'claimed',
          },
        }) as PendingLoopAction;
      const working = [entry(false)];
      const asking = [entry(true)];
      expect([...reconcileApprovals(asking, working).resolved]).toEqual([]);
      expect([...reconcileApprovals(working, asking).resolved]).toEqual([]);
      expect([...reconcileApprovals(working, [], 'parked').resolved]).toEqual([]);
      expect([...reconcileApprovals(working, []).resolved]).toEqual(['parked']);
    },
  );
  it('never sends a command or shows a live budget from another branch', () => {
    const loop = { topicId: 'topic', threadId: 'branch' };
    const state = { gatewayConnections: { one: { getLoop: () => loop } } } as unknown as Parameters<
      typeof loopForTopic
    >[0];
    expect(loopForTopic(state, 'topic', 'branch')).toBe(loop);
    expect(loopForTopic(state, 'topic')).toBeUndefined();
    expect(loopForTopic(state, 'other', 'branch')).toBeUndefined();
    expect(loopForTopic(state, 'topic', 'other')).toBeUndefined();
  });
  it('retains a command ID across an uncertain response, then allocates a new ID for a new send', async () => {
    const { command, loop, refresh } = setup();
    command.mockRejectedValueOnce(new TypeError('offline'));
    const send = () => sendLoopText(loop, 'steer', 'test');
    await expect(send()).rejects.toThrow('offline');
    await expect(send()).resolves.toBe(true);
    await send();
    expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
    expect(command.mock.calls[2][1].commandId).not.toBe(command.mock.calls[0][1].commandId);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('cannot replay a command under another generation or act as an observer', async () => {
    const { command, loop, view } = setup();
    command.mockRejectedValueOnce(new Error('stale'));
    await expect(sendLoopText(loop, 'followUp', 'next')).rejects.toThrow('stale');
    view.generation = 2;
    await sendLoopText(loop, 'followUp', 'next');
    expect(command.mock.calls[1][1].commandId).not.toBe(command.mock.calls[0][1].commandId);
    expect(command.mock.calls[1][1]).toMatchObject({
      generation: 2,
      kind: 'followUp',
      text: 'next',
    });
    view.scope = 'workspace';
    await expect(sendLoopText(loop, 'followUp', 'next')).resolves.toBe(false);
    expect(command).toHaveBeenCalledTimes(2);
  });

  it('does not send steer or queued model turns to an external CLI execution', async () => {
    const { command, loop, view } = setup();
    Object.assign(view, { heteroType: 'codex' });
    await expect(sendLoopText(loop, 'steer', 'text')).resolves.toBe(false);
    await expect(sendLoopText(loop, 'followUp', 'text')).resolves.toBe(false);
    expect(command).not.toHaveBeenCalled();
  });
});

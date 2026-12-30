import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTopicsStatus, subscribeRealtimeTopic, subscribeTopicsStatus } from '@/libs/realtime';
import { cacheScope } from '@/libs/replica';
import { setReplicaLivePort } from '@/libs/replica/live';
import { agentSignalService } from '@/services/agentSignal';
import { useAgentSignalStore } from '@/store/agentSignal';
import { initialState } from '@/store/agentSignal/initialState';
import { syncReceiptSkillChanges } from '@/store/agentSignal/skillSync';

import { useAgentSignalReceipts } from './useAgentSignalReceipts';

const { receipt } = vi.hoisted(() => ({
  receipt: {
    agentId: 'agent-1',
    anchorMessageId: 'assistant-1',
    createdAt: 1_700_000,
    detail: 'Saved this for future replies',
    id: 'receipt-1',
    kind: 'memory' as const,
    sourceId: 'source-1',
    sourceType: 'client.gateway.runtime_end',
    status: 'applied' as const,
    title: 'Memory saved',
    topicId: 'topic-1',
    userId: 'user-1',
  },
}));

// Poll timing only: persistence is covered by `src/store/agentSignal/replica.test.ts`.
vi.mock('@/libs/swr', async () => {
  const swr = await import('swr');
  return { mutate: swr.mutate, useClientDataSWR: swr.default };
});

vi.mock('@/services/agentSignal', () => ({
  agentSignalService: {
    listReceipts: vi.fn().mockResolvedValue({
      cursor: undefined,
      receipts: [receipt],
    }),
  },
}));

vi.mock('@/store/agentSignal/skillSync', () => ({
  syncReceiptSkillChanges: vi.fn(async () => undefined),
}));

const message = (input: Partial<UIChatMessage> & { id: string; role: UIChatMessage['role'] }) =>
  ({
    content: '',
    createdAt: 1,
    updatedAt: 1,
    ...input,
  }) as UIChatMessage;

describe('useAgentSignalReceipts', () => {
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(SWRConfig, { value: { provider: () => new Map() } }, children);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    useAgentSignalStore.setState({ ...initialState });
    const scope = crypto.randomUUID();
    vi.spyOn(cacheScope, 'get').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'use').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(false);
    vi.spyOn(cacheScope, 'canHydrate').mockReturnValue(false);
  });

  afterEach(() => {
    setReplicaLivePort({
      getStatus: getTopicsStatus,
      subscribe: subscribeRealtimeTopic,
      subscribeStatus: subscribeTopicsStatus,
    });
  });

  /** Push is live; `notify()` delivers an Agent Signal notice to whoever listens. */
  const livePush = () => {
    const handlers = new Set<() => void>();
    setReplicaLivePort({
      getStatus: () => 'live',
      subscribe: (topic, handler) => {
        if (topic.kind !== 'user' || topic.topic !== 'agentsignal') return () => {};
        const run = () => handler({ kind: 'user', topic: 'agentsignal' });
        handlers.add(run);
        return () => handlers.delete(run);
      },
      subscribeStatus: () => () => {},
    });
    return { notify: () => handlers.forEach((run) => run()) };
  };

  const renderReceiptsHook = (input: Parameters<typeof useAgentSignalReceipts>[0]) =>
    renderHook(() => useAgentSignalReceipts(input), { wrapper });

  it('groups anchored receipts by anchorMessageId', async () => {
    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [
        message({ id: 'user-1', role: 'user' }),
        message({ id: 'assistant-1', parentId: 'user-1', role: 'assistant' }),
      ],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-1')).toEqual([
        expect.objectContaining({ id: 'receipt-1' }),
      ]);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledWith({
      agentId: 'agent-1',
      limit: 20,
      topicId: 'topic-1',
    });
  });

  it('holds receipts of the running turn until the agent run finishes', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        { ...receipt, anchorMessageId: 'assistant-1', id: 'receipt-previous-turn' },
        { ...receipt, anchorMessageId: 'assistant-2', id: 'receipt-running-turn' },
      ],
    });
    const displayMessages = [
      message({ id: 'user-1', role: 'user' }),
      message({ id: 'assistant-1', parentId: 'user-1', role: 'assistant' }),
      message({ id: 'user-2', role: 'user' }),
      message({ id: 'assistant-2', parentId: 'user-2', role: 'assistant' }),
    ];

    const { result, rerender } = renderHook(
      ({ holdLatestTurn }: { holdLatestTurn: boolean }) =>
        useAgentSignalReceipts({
          agentId: 'agent-1',
          displayMessages,
          enabled: true,
          holdLatestTurn,
          topicId: 'topic-1',
        }),
      { initialProps: { holdLatestTurn: true }, wrapper },
    );

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-1')).toEqual([
        expect.objectContaining({ id: 'receipt-previous-turn' }),
      ]);
    });
    expect(result.current.receiptsByAnchor.get('assistant-2')).toBeUndefined();

    rerender({ holdLatestTurn: false });

    expect(result.current.receiptsByAnchor.get('assistant-2')).toEqual([
      expect.objectContaining({ id: 'receipt-running-turn' }),
    ]);
  });

  it('holds receipts across a mid-run steer until the agent run finishes', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        { ...receipt, anchorMessageId: 'group-a', id: 'receipt-before-steer' },
        { ...receipt, anchorMessageId: 'group-b', id: 'receipt-after-steer' },
      ],
    });
    const displayMessages = [
      message({ id: 'user-1', role: 'user' }),
      message({ id: 'group-a', parentId: 'user-1', role: 'assistantGroup' }),
      message({
        id: 'steer-1',
        metadata: { steer: true },
        parentId: 'group-a',
        role: 'user',
      }),
      message({ id: 'group-b', parentId: 'steer-1', role: 'assistantGroup' }),
    ];

    const { result, rerender } = renderHook(
      ({ holdLatestTurn }: { holdLatestTurn: boolean }) =>
        useAgentSignalReceipts({
          agentId: 'agent-1',
          displayMessages,
          enabled: true,
          holdLatestTurn,
          topicId: 'topic-1',
        }),
      { initialProps: { holdLatestTurn: true }, wrapper },
    );

    await waitFor(() => {
      expect(agentSignalService.listReceipts).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.receiptsByAnchor.size).toBe(0);

    rerender({ holdLatestTurn: false });

    expect(
      [...result.current.receiptsByAnchor.values()]
        .flat()
        .map((item) => item.id)
        .sort(),
    ).toEqual(['receipt-after-steer', 'receipt-before-steer']);
  });

  it('groups anchored receipts under the assistant group when the anchor is a child block', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [{ ...receipt, anchorMessageId: 'assistant-child-2', id: 'receipt-child-anchor' }],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [
        message({ id: 'user-1', role: 'user' }),
        message({
          children: [
            { content: 'First assistant step', id: 'assistant-child-1' },
            { content: 'Final assistant step', id: 'assistant-child-2' },
          ],
          id: 'assistant-group-1',
          parentId: 'user-1',
          role: 'assistantGroup',
        }),
      ],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-group-1')).toEqual([
        expect.objectContaining({ id: 'receipt-child-anchor' }),
      ]);
    });
    expect(result.current.receiptsByAnchor.get('assistant-child-2')).toBeUndefined();
  });

  it('groups trigger-only receipts under the assistant child message when present', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        {
          ...receipt,
          anchorMessageId: undefined,
          id: 'receipt-trigger',
          triggerMessageId: 'user-1',
        },
      ],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [
        message({ id: 'user-1', role: 'user' }),
        message({ id: 'assistant-1', parentId: 'user-1', role: 'assistant' }),
      ],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-1')).toEqual([
        expect.objectContaining({ id: 'receipt-trigger' }),
      ]);
    });
    expect(result.current.receiptsByAnchor.get('user-1')).toBeUndefined();
  });

  it('groups trigger-only receipts under the assistant group child message when present', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        {
          ...receipt,
          anchorMessageId: undefined,
          id: 'receipt-trigger',
          triggerMessageId: 'user-1',
        },
      ],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [
        message({ id: 'user-1', role: 'user' }),
        message({ id: 'assistant-group-1', parentId: 'user-1', role: 'assistantGroup' }),
      ],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-group-1')).toEqual([
        expect.objectContaining({ id: 'receipt-trigger' }),
      ]);
    });
    expect(result.current.receiptsByAnchor.get('user-1')).toBeUndefined();
  });

  it('re-anchors steered continuation receipts under the original visible host group', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        { ...receipt, anchorMessageId: 'assistant-group-2', id: 'receipt-continuation-group' },
        { ...receipt, anchorMessageId: 'assistant-child-2', id: 'receipt-continuation-child' },
        {
          ...receipt,
          anchorMessageId: undefined,
          id: 'receipt-continuation-trigger',
          triggerMessageId: 'steer-1',
        },
      ],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [
        message({ id: 'user-1', role: 'user' }),
        message({ id: 'assistant-group-1', parentId: 'user-1', role: 'assistantGroup' }),
        message({ id: 'steer-1', metadata: { steer: true }, role: 'user' }),
        message({
          children: [{ content: 'Final assistant step', id: 'assistant-child-2' }],
          id: 'assistant-group-2',
          parentId: 'steer-1',
          role: 'assistantGroup',
        }),
      ],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('assistant-group-1')).toEqual([
        expect.objectContaining({ id: 'receipt-continuation-group' }),
        expect.objectContaining({ id: 'receipt-continuation-child' }),
        expect.objectContaining({ id: 'receipt-continuation-trigger' }),
      ]);
    });
    expect(result.current.receiptsByAnchor.get('assistant-group-2')).toBeUndefined();
    expect(result.current.receiptsByAnchor.get('steer-1')).toBeUndefined();
  });

  it('groups trigger-only receipts under the trigger message when no assistant child exists', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [
        {
          ...receipt,
          anchorMessageId: undefined,
          id: 'receipt-trigger',
          triggerMessageId: 'user-1',
        },
      ],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [message({ id: 'user-1', role: 'user' })],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(result.current.receiptsByAnchor.get('user-1')).toEqual([
        expect.objectContaining({ id: 'receipt-trigger' }),
      ]);
    });
  });

  it('does not group receipts without anchorMessageId or triggerMessageId', async () => {
    vi.mocked(agentSignalService.listReceipts).mockResolvedValueOnce({
      cursor: undefined,
      receipts: [{ ...receipt, anchorMessageId: undefined, id: 'receipt-floating' }],
    });

    const { result } = renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [message({ id: 'assistant-1', role: 'assistant' })],
      enabled: true,
      topicId: 'topic-1',
    });

    await waitFor(() => {
      expect(agentSignalService.listReceipts).toHaveBeenCalled();
    });
    expect([...result.current.receiptsByAnchor.values()].flat()).toEqual([]);
    expect('unanchoredReceipts' in result.current).toBe(false);
  });

  it('does not fetch receipts when the feature flag is disabled', async () => {
    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: false,
      topicId: 'topic-1',
    });

    expect(agentSignalService.listReceipts).not.toHaveBeenCalled();
  });

  it('keeps refreshing receipts while the current topic is mounted', async () => {
    vi.useFakeTimers();
    vi.mocked(agentSignalService.listReceipts)
      .mockResolvedValueOnce({
        cursor: undefined,
        receipts: [receipt],
      })
      .mockResolvedValueOnce({
        cursor: undefined,
        receipts: [],
      });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });

    // Let the first request settle (it also writes the replica) before timing polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(2);
    expect(agentSignalService.listReceipts).toHaveBeenLastCalledWith({
      agentId: 'agent-1',
      limit: 20,
      sinceCreatedAt: 1_700_000,
      topicId: 'topic-1',
    });
  });

  it('hands receipts that arrive after the first read to the skill refresh', async () => {
    vi.useFakeTimers();
    const skillReceipt = {
      ...receipt,
      createdAt: 1_800_000,
      id: 'receipt-skill',
      kind: 'skill' as const,
      target: { id: 'skl_1', title: 'Release notes', type: 'skill' as const },
    };
    vi.mocked(agentSignalService.listReceipts)
      .mockResolvedValueOnce({ cursor: undefined, receipts: [receipt] })
      .mockResolvedValueOnce({ cursor: undefined, receipts: [skillReceipt] });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });

    // The first read has no baseline: nothing on it is news.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(syncReceiptSkillChanges).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(2);
    expect(syncReceiptSkillChanges).toHaveBeenCalledWith([receipt], [skillReceipt]);
  });

  it('backs off receipt refreshes when no new receipts are available', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [],
    });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });

    // Let the first request settle (it also writes the replica) before timing polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(3);
  });

  it('stops refreshing receipts after five minutes in the current topic scope', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [],
    });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });

    // Let the first request settle (it also writes the replica) before timing polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    const callsAtTimeout = vi.mocked(agentSignalService.listReceipts).mock.calls.length;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(callsAtTimeout);
  });

  it('restarts the polling window when new work starts in the same topic scope', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [],
    });

    const { rerender } = renderHook(
      ({ pollingSignal }) =>
        useAgentSignalReceipts({
          agentId: 'agent-1',
          displayMessages: [],
          enabled: true,
          pollingSignal,
          topicId: 'topic-1',
        }),
      { initialProps: { pollingSignal: 'assistant-1' }, wrapper },
    );

    // Let the first request settle (it also writes the replica) before timing polls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    const callsAtTimeout = vi.mocked(agentSignalService.listReceipts).mock.calls.length;

    vi.setSystemTime(new Date(5 * 60_000));
    rerender({ pollingSignal: 'assistant-2' });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(callsAtTimeout + 1);
  });

  it('re-reads at once when an Agent Signal notice arrives', async () => {
    vi.useFakeTimers();
    const push = livePush();
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [receipt],
    });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(1);

    await act(async () => {
      push.notify();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(2);
    expect(agentSignalService.listReceipts).toHaveBeenLastCalledWith({
      agentId: 'agent-1',
      limit: 20,
      sinceCreatedAt: 1_700_000,
      topicId: 'topic-1',
    });
  });

  it('stops the short poll while push is live: receipts are announced', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    livePush();
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [],
    });

    renderReceiptsHook({
      agentId: 'agent-1',
      displayMessages: [],
      enabled: true,
      topicId: 'topic-1',
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });

    expect(agentSignalService.listReceipts).toHaveBeenCalledTimes(1);
  });

  it('reads the full head again when a topic is reopened', async () => {
    vi.useFakeTimers();
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [receipt],
    });

    const { rerender } = renderHook(
      ({ topicId }) =>
        useAgentSignalReceipts({
          agentId: 'agent-1',
          displayMessages: [],
          enabled: true,
          topicId,
        }),
      { initialProps: { topicId: 'topic-1' }, wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    rerender({ topicId: 'topic-2' });
    // Past the dedupe window, so reopening topic-1 requests at once.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    vi.mocked(agentSignalService.listReceipts).mockClear();
    rerender({ topicId: 'topic-1' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    // An Undo made elsewhere changes an older receipt, which a `sinceCreatedAt`
    // read would never return.
    expect(vi.mocked(agentSignalService.listReceipts).mock.calls[0]?.[0]).toEqual({
      agentId: 'agent-1',
      limit: 20,
      topicId: 'topic-1',
    });
  });

  it('keeps reconciling the full head when the reopen read fails', async () => {
    vi.useFakeTimers();
    vi.mocked(agentSignalService.listReceipts).mockResolvedValue({
      cursor: undefined,
      receipts: [receipt],
    });

    const { rerender } = renderHook(
      ({ topicId }) =>
        useAgentSignalReceipts({
          agentId: 'agent-1',
          displayMessages: [],
          enabled: true,
          topicId,
        }),
      { initialProps: { topicId: 'topic-1' }, wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    rerender({ topicId: 'topic-2' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    vi.mocked(agentSignalService.listReceipts).mockClear();
    vi.mocked(agentSignalService.listReceipts).mockRejectedValueOnce(new Error('offline'));
    rerender({ topicId: 'topic-1' });
    // The reopen read fails, then SWR's error retry (2.5–7.5 s) runs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    const calls = vi.mocked(agentSignalService.listReceipts).mock.calls.map(([input]) => input);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // The retry is a full head too, so an Undo made elsewhere still reaches this view.
    expect(calls[1]).toEqual({ agentId: 'agent-1', limit: 20, topicId: 'topic-1' });
  });
});

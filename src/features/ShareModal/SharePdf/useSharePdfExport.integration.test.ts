import { parse } from '@lobechat/conversation-flow';
import { type UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSharePdfExport } from './useSharePdfExport';

const { exportPdf, getReasonings, getToolResultPayloads, shareData } = vi.hoisted(() => ({
  exportPdf: vi.fn(),
  getReasonings: vi.fn(),
  getToolResultPayloads: vi.fn(),
  shareData: vi.fn(),
}));

vi.mock('@/libs/trpc/client/lambda', () => ({
  lambdaQuery: { exporter: { exportPdf: { useMutation: () => ({ mutateAsync: exportPdf }) } } },
}));
vi.mock('@/services/message', () => ({
  messageService: { getReasonings, getToolResultPayloads },
}));
vi.mock('../ShareDataProvider', () => ({ useShareData: shareData }));

const options = { includeTool: true, includeUser: true, withRole: true, withSystemRole: false };
const user = { content: 'private question', id: 'user', role: 'user' };
const reply = { content: 'answer', id: 'reply', role: 'assistant' };
const tool = { content: '', id: 'lookup', payloadOmitted: 'render', role: 'tool' };
const topic = {
  context: { agentId: 'agent', topicId: 'topic' },
  displayMessages: [user, reply],
  title: 'Report',
};
const render = () => renderHook(useSharePdfExport, { initialProps: options });
const tick = (ms = 500) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const resultA = { filename: 'first.pdf', pdf: btoa('first') };
const resultB = { filename: 'second.pdf', pdf: btoa('second') };

describe('PDF download readiness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    shareData.mockReturnValue(topic);
    exportPdf.mockResolvedValue(resultA);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it('keeps the preview but blocks the old download during debounce and rendering', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const next = Promise.withResolvers<typeof resultB>();
    const { result, rerender } = render();
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    expect(exportPdf.mock.calls[0][0].content).toContain('private question');

    exportPdf.mockReturnValueOnce(next.promise);
    rerender({ ...options, includeUser: false });
    expect(result.current.pdfData).toBe(resultA.pdf);
    expect(result.current.isDownloadReady).toBe(false);
    await act(() => result.current.downloadPdf());
    expect(click).not.toHaveBeenCalled();
    await tick();
    expect(exportPdf.mock.calls[1][0].content).not.toContain('private question');
    expect(result.current.isDownloadReady).toBe(false);
    expect(result.current.pdfData).toBe(resultA.pdf);

    await act(async () => next.resolve(resultB));
    expect(result.current.isDownloadReady).toBe(true);
    expect(result.current.pdfData).toBe(resultB.pdf);
    await act(() => result.current.downloadPdf());
    expect(click).toHaveBeenCalledOnce();
    expect(click.mock.instances[0]).toMatchObject({ download: 'second.pdf' });

    shareData.mockReturnValue({ ...topic, displayMessages: [] });
    rerender({ ...options, includeUser: false });
    expect(result.current.isEmpty).toBe(true);
    expect(result.current.pdfData).toBeNull();
    expect(result.current.isDownloadReady).toBe(false);
  });

  it('does not accept a response that finishes before the new debounce fires', async () => {
    const first = Promise.withResolvers<typeof resultA>();
    exportPdf.mockReturnValueOnce(first.promise).mockResolvedValueOnce(resultB);
    const { result, rerender } = render();
    await tick();
    shareData.mockReturnValue({
      ...topic,
      displayMessages: [user, { ...reply, content: 'updated' }],
    });
    rerender(options);
    await act(async () => first.resolve(resultA));
    expect(result.current.isDownloadReady).toBe(false);
    await tick();
    expect(exportPdf.mock.calls[1][0].content).toContain('updated');
    expect(result.current.isDownloadReady).toBe(true);
    expect(result.current.pdfData).toBe(resultB.pdf);
    shareData.mockReturnValue({ ...topic, context: { ...topic.context, topicId: 'new-topic' } });
    rerender(options);
    expect(result.current.pdfData).toBeNull();
    expect(result.current.isDownloadReady).toBe(false);
  });

  it('clears the previous PDF on a failed update and retries the current selection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result, rerender } = render();
    await tick();

    exportPdf.mockRejectedValueOnce(new Error('Render failed')).mockResolvedValueOnce(resultB);
    rerender({ ...options, includeUser: false });
    await tick();
    expect(result.current.pdfData).toBeNull();
    expect(result.current.error).toBe('Render failed');
    expect(result.current.isDownloadReady).toBe(false);

    await act(async () => result.current.regenerate());
    expect(exportPdf.mock.calls[2][0].content).not.toContain('private question');
    expect(result.current.error).toBeNull();
    expect(result.current.isDownloadReady).toBe(true);
    expect(result.current.pdfData).toBe(resultB.pdf);
  });

  it('does not wait for projected reasoning or excluded tools', async () => {
    shareData.mockReturnValue({
      ...topic,
      displayMessages: [{ ...reply, reasoning: { contentOmitted: true } }, tool],
    });
    const { result } = renderHook(() => useSharePdfExport({ ...options, includeTool: false }));
    await tick();
    expect(getReasonings).not.toHaveBeenCalled();
    expect(getToolResultPayloads).not.toHaveBeenCalled();
    expect(exportPdf.mock.calls[0][0].content).toContain('answer');
    expect(result.current.isDownloadReady).toBe(true);
  });

  it('restores a grouped tool result for a shared message and blocks overlapping retries', async () => {
    const call = {
      apiName: 'search',
      arguments: '{}',
      id: 'call',
      identifier: 'search',
      type: 'default',
    };
    const dbMessages = [
      { ...user, createdAt: 1, parentId: null, updatedAt: 1 },
      { ...reply, createdAt: 2, parentId: user.id, tools: [call], updatedAt: 2 },
      {
        ...tool,
        createdAt: 3,
        parentId: reply.id,
        plugin: call,
        tool_call_id: call.id,
        updatedAt: 3,
      },
    ];
    const displayMessages = parse(dbMessages as Parameters<typeof parse>[0]).flatList;
    const group = displayMessages[1] as UIChatMessage;
    expect(group.role).toBe('assistantGroup');
    const restore = Promise.withResolvers<Record<string, { content: string }>>();
    getToolResultPayloads.mockResolvedValueOnce({}).mockReturnValueOnce(restore.promise);
    shareData.mockReturnValue({ ...topic, dbMessages, displayMessages });
    const { result } = renderHook(() => useSharePdfExport(options, group));
    await tick(600);
    expect(getToolResultPayloads).toHaveBeenCalledWith(['lookup']);
    expect(result.current.isIncomplete).toBe(true);
    expect(result.current.isDownloadReady).toBe(false);
    expect(exportPdf).not.toHaveBeenCalled();

    await act(async () => result.current.regenerate());
    expect(result.current.isDownloadReady).toBe(false);
    expect(result.current.isIncomplete).toBe(false);
    await act(async () => result.current.regenerate());
    expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
    expect(exportPdf).not.toHaveBeenCalled();

    await act(async () => restore.resolve({ lookup: { content: 'restored value' } }));
    await tick();
    expect(exportPdf).toHaveBeenCalledOnce();
    expect(exportPdf.mock.calls[0][0].content).toContain('restored value');
    expect(exportPdf.mock.calls[0][0].content).not.toContain('private question');
    expect(result.current.isDownloadReady).toBe(true);
  });

  it.each(['raw', 'folded'])(
    'requires fresh %s tool results after an equal-length edit and a failed refresh',
    async (kind) => {
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const id = 'revision-' + kind;
      const group = {
        children: [
          {
            content: 'answer',
            id: reply.id,
            tools: [{ id: 'call', result: { content: '', contentLength: 3, id } }],
          },
        ],
        createdAt: 1,
        id: 'group',
        role: 'assistantGroup',
        updatedAt: 1,
      };
      const select = (updatedAt: number) =>
        shareData.mockReturnValue({
          ...topic,
          dbMessages: kind === 'raw' ? [{ ...tool, contentLength: 3, id, updatedAt }] : [],
          displayMessages: [user, { ...group }],
        });

      const refresh = Promise.withResolvers<Record<string, { content: string }>>();
      getToolResultPayloads
        .mockResolvedValueOnce({ [id]: { content: 'AAA' } })
        .mockReturnValueOnce(refresh.promise)
        .mockResolvedValueOnce({ [id]: { content: 'BBB' } });
      select(2);
      const { result, rerender } = render();
      await tick(1100);
      expect(result.current.isDownloadReady).toBe(true);
      expect(exportPdf.mock.calls[0][0].content).toContain('AAA');

      // The folded row has only the parent's timestamp. Neither its id nor length changed.
      select(3);
      rerender(options);
      expect(result.current.isDownloadReady).toBe(false);
      await tick(1100);
      expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
      await act(() => result.current.downloadPdf());
      await act(async () => refresh.reject(new Error('offline')));
      await tick();
      expect(result.current.isIncomplete).toBe(true);
      expect(result.current.isDownloadReady).toBe(false);
      await act(() => result.current.downloadPdf());
      expect(click).not.toHaveBeenCalled();
      expect(exportPdf).toHaveBeenCalledOnce();

      exportPdf.mockResolvedValueOnce(resultB);
      await act(async () => result.current.regenerate());
      await tick();
      expect(exportPdf).toHaveBeenCalledTimes(2);
      expect(exportPdf.mock.calls[1][0].content).toContain('BBB');
      expect(exportPdf.mock.calls[1][0].content).not.toContain('AAA');
      expect(result.current.pdfData).toBe(resultB.pdf);
      expect(result.current.isDownloadReady).toBe(true);
    },
  );

  it('ignores late results after exclusion and starts a new read on re-inclusion', async () => {
    const pending = Promise.withResolvers<Record<string, { content: string }>>();
    getToolResultPayloads.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
      late: { content: 'fresh' },
    });
    shareData.mockReturnValue({ ...topic, displayMessages: [reply, { ...tool, id: 'late' }] });
    const { result, rerender } = render();
    await tick();
    rerender({ ...options, includeTool: false });
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    expect(getToolResultPayloads).toHaveBeenCalledOnce();
    await act(async () => pending.resolve({ late: { content: 'outdated' } }));
    await tick(10);
    expect(exportPdf).toHaveBeenCalledOnce();
    rerender(options);
    expect(result.current.isDownloadReady).toBe(false);
    await tick(1100);
    expect(exportPdf).toHaveBeenCalledTimes(2);
    expect(exportPdf.mock.calls[1][0].content).toContain('fresh');
    expect(exportPdf.mock.calls[1][0].content).not.toContain('outdated');
  });

  it('keeps a shared reply ready while an unrelated message streams', async () => {
    const message = { ...reply, createdAt: 1, updatedAt: 1 } as UIChatMessage;
    const { result, rerender } = renderHook(() => useSharePdfExport(options, message));
    for (let n = 1; n <= 4; n++) {
      await tick(250);
      const rows = [message, { ...reply, content: 'x'.repeat(n), id: 'stream' }];
      shareData.mockReturnValue({ ...topic, dbMessages: rows, displayMessages: rows });
      rerender();
    }
    expect(exportPdf).toHaveBeenCalledOnce();
    expect(result.current.isDownloadReady).toBe(true);
  });

  it('keeps an unchanged PDF ready while excluded tools and reasoning stream', async () => {
    const settings = { ...options, includeTool: false };
    const { result, rerender } = renderHook(useSharePdfExport, { initialProps: settings });
    await tick();
    for (let n = 1; n <= 4; n++) {
      const rows = [
        user,
        { ...reply, reasoning: { content: 'x'.repeat(n) } },
        { ...tool, contentLength: n },
      ];
      shareData.mockReturnValue({ ...topic, dbMessages: rows, displayMessages: rows });
      rerender(settings);
      expect(result.current.isDownloadReady).toBe(true);
      await tick(250);
    }
    await tick();
    expect(exportPdf).toHaveBeenCalledOnce();
    expect(getToolResultPayloads).not.toHaveBeenCalled();
  });

  it.each(['raw', 'folded'])(
    'keeps a PDF with a %s result ready while only reasoning streams',
    async (kind) => {
      const source =
        kind === 'raw'
          ? tool
          : {
              children: [
                {
                  content: 'prior',
                  id: 'child',
                  tools: [{ id: 'call', result: { content: '', contentLength: 6, id: 'lookup' } }],
                },
              ],
              id: 'prior',
              role: 'assistantGroup',
            };
      getToolResultPayloads.mockResolvedValue({ lookup: { content: 'stored' } });
      shareData.mockReturnValue({ ...topic, displayMessages: [source, reply] });
      const { result, rerender } = render();
      await tick();

      for (let n = 1; n <= 4; n++) {
        shareData.mockReturnValue({
          ...topic,
          displayMessages: [source, { ...reply, reasoning: { content: 'x'.repeat(n) } }],
        });
        rerender(options);
        expect(result.current.isDownloadReady).toBe(true);
        await tick(250);
      }
      await tick();
      expect(getToolResultPayloads).toHaveBeenCalledOnce();
      expect(exportPdf).toHaveBeenCalledOnce();
    },
  );

  it('checks for a silent edit before saving an already open PDF', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const check = Promise.withResolvers<Record<string, { content: string }>>();
    shareData.mockReturnValue({ ...topic, displayMessages: [reply, tool] });
    getToolResultPayloads
      .mockResolvedValueOnce({ lookup: { content: 'AAA' } })
      .mockReturnValueOnce(check.promise)
      .mockResolvedValue({ lookup: { content: 'BBB' } });
    const { result } = render();
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    exportPdf.mockResolvedValueOnce(resultB);

    act(() => {
      void result.current.downloadPdf();
    });
    expect(result.current.isDownloadReady).toBe(false);
    await act(async () => check.resolve({ lookup: { content: 'BBB' } }));
    expect(click).not.toHaveBeenCalled();
    expect(exportPdf.mock.calls[1][0].content).toContain('BBB');
    expect(result.current.pdfData).toBe(resultB.pdf);
    await act(async () => {
      await result.current.downloadPdf();
    });
    expect(click).toHaveBeenCalledOnce();
    expect(click.mock.instances[0]).toMatchObject({ download: 'second.pdf' });
  });
});

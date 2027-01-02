import { parse } from '@lobechat/conversation-flow';
import { type UIChatMessage } from '@lobechat/types';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type FieldType } from '../ShareText/type';
import { useSharePdfExport } from './useSharePdfExport';

const { exportPdf, getReasonings, getToolResultPayloads, shareData } = vi.hoisted(() => ({
  exportPdf: vi.fn(),
  getReasonings: vi.fn(),
  getToolResultPayloads: vi.fn(),
  shareData: vi.fn(),
}));

vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { exporter: { exportPdf: { mutate: exportPdf } } },
}));
vi.mock('@/services/message', () => ({
  messageService: { getReasonings, getToolResultPayloads },
}));
vi.mock('../ShareDataProvider', () => ({ useShareData: shareData }));

const options = { includeTool: true, includeUser: true, withRole: true, withSystemRole: false };
const user = { content: 'private question', id: 'user', role: 'user' };
const reply = { content: 'answer', id: 'reply', role: 'assistant' };
const tool = {
  content: '',
  contentLength: 3,
  id: 'lookup',
  payloadOmitted: 'render',
  role: 'tool',
  updatedAt: new Date(1000),
};
const second = { ...tool, id: 'second' };
/** A finished reply whose raw tool row is not loaded, so only the parent's timestamp is known. */
const folded = (contentLength = 3) => ({
  children: [
    {
      content: 'answer',
      id: 'child',
      tools: [{ id: 'call', result: { content: '', contentLength, id: tool.id } }],
    },
  ],
  id: 'group',
  role: 'assistantGroup',
  updatedAt: new Date(1000),
});
const thinking = (content: string) => ({
  ...reply,
  id: 'other',
  reasoning: { content },
  updatedAt: new Date(content.length),
});
const topic = {
  context: { agentId: 'agent', topicId: 'topic' },
  dbMessages: [] as object[],
  displayMessages: [user, reply] as object[],
  title: 'Report',
};

/** Like a server snapshot, every update replaces all row objects. */
const show = (data: Partial<typeof topic> = {}) =>
  shareData.mockReturnValue(structuredClone({ ...topic, ...data }));
let isOpen: boolean;
const render = (settings: FieldType = options, message?: object) => {
  const client = new QueryClient();
  const useExport = (value: FieldType) => useSharePdfExport(value, message as UIChatMessage);
  const wrapper = ({ children }: PropsWithChildren) =>
    createElement(QueryClientProvider, { client }, isOpen && children);
  return { client, ...renderHook(useExport, { initialProps: settings, wrapper }) };
};
/** Let time pass after an action, in steps because React renders at the end of each `act`. */
const tick = async (ms = 600, action = () => {}) => {
  await act(async () => action());
  for (let passed = 0; passed < ms; passed += 50) await act(() => vi.advanceTimersByTimeAsync(50));
};
/** Let the result of an action arrive, but no new render start. */
const settle = (action: () => void) => tick(50, action);

type View = ReturnType<typeof render>;
type Pdf = { filename: string; pdf: string };
type Payloads = Record<string, { content: string }>;
/** The rendered file holds its own source, so a test can tell which text was saved. */
const file = (content: string): Pdf => ({
  filename: 'report.pdf',
  pdf: Buffer.from(content).toString('base64'),
});
const exported = (call: number): string => exportPdf.mock.calls[call][0].content;
const payloads = (text: string, ids = [tool.id, second.id]): Payloads =>
  Object.fromEntries(ids.map((id) => [id, { content: `${text} of ${id}` }]));
const stored = (text: string) => async (ids: string[]) => payloads(text, ids);
/** The whole file for the question and both tool results. */
const report = (text: string) => `# Report
##### User:

private question

##### Tools Calling:

\`\`\`json
${text} of lookup
\`\`\`

##### Tools Calling:

\`\`\`json
${text} of second
\`\`\``;

describe('PDF download readiness', () => {
  /** The files that an anchor click started to download. */
  const saved: { blob?: Blob; name: string }[] = [];
  const save = (view: View) => act(() => view.result.current.downloadPdf());
  const toggleTools = ({ rerender }: View) => {
    rerender({ ...options, includeTool: false });
    rerender(options);
  };
  const savedText = () => Promise.all(saved.map(({ blob }) => blob?.text()));

  beforeEach(() => {
    vi.useFakeTimers();
    saved.length = 0;
    isOpen = true;
    const blobs = new Map<string, Blob>();
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = `blob:${blobs.size}`;
      blobs.set(url, blob as Blob);
      return url;
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ blob: blobs.get(this.href), name: this.download });
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    show();
    exportPdf.mockImplementation(async ({ content }) => file(content));
    getToolResultPayloads.mockImplementation(stored('AAA'));
  });

  afterEach(() => {
    onlineManager.setOnline(true);
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.useRealTimers();
  });

  it('blocks the old PDF from an option change until the new one is rendered', async () => {
    const view = render();
    const { result, rerender } = view;
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    const old = result.current.pdfData;

    const next = Promise.withResolvers<Pdf>();
    exportPdf.mockReturnValueOnce(next.promise);
    rerender({ ...options, includeUser: false });
    expect(result.current).toMatchObject({ isDownloadReady: false, pdfData: old });
    await tick();
    expect(result.current).toMatchObject({ isDownloadReady: false, pdfData: old });

    await settle(() => next.resolve(file(exported(1))));
    expect(await save(view)).toBe(true);
    expect(exportPdf).toHaveBeenCalledTimes(2);
    expect(await savedText()).toEqual([exported(1)]);
    expect(saved[0].name).toBe('report.pdf');
    expect(exported(0)).toContain('private question');
    expect(exported(1)).not.toContain('private question');

    show({ displayMessages: [] });
    rerender({ ...options, includeUser: false });
    expect(result.current).toMatchObject({ isDownloadReady: false, isEmpty: true, pdfData: null });
  });

  it.each([
    { after: 400, name: 'before the next render', renders: 1 },
    { after: 600, name: 'during the next render', renders: 2 },
    { after: 600, fails: true, name: 'during a render that fails', renders: 2 },
  ])('keeps the PDF when an option is changed back $name', async ({ after, fails, renders }) => {
    const { result, rerender } = render();
    await tick();
    const { pdfData } = result.current;
    const late = Promise.withResolvers<Pdf>();
    exportPdf.mockReturnValueOnce(late.promise);
    rerender({ ...options, withRole: false });
    await tick(after);
    rerender(options);
    await settle(() => (fails ? late.reject(new Error('boom')) : late.resolve(file('late'))));
    expect(result.current).toMatchObject({ isDownloadReady: true, pdfData });
    await tick(1000);
    expect(result.current).toMatchObject({ isDownloadReady: true, pdfData });
    expect(exportPdf).toHaveBeenCalledTimes(renders);
  });

  it('stays blocked while the text of an included reply changes', async () => {
    const { result, rerender } = render();
    await tick();
    for (let n = 1; n <= 10; n++) {
      show({ displayMessages: [user, { ...reply, content: 'x'.repeat(n) }] });
      rerender(options);
      expect(result.current.isDownloadReady).toBe(false);
      await tick(100);
    }
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    expect(exportPdf).toHaveBeenCalledTimes(2);
  });

  it('blocks the export if tool results are included again but cannot be read', async () => {
    show({ displayMessages: [reply, tool] });
    const { result, rerender } = render();
    await tick();
    rerender({ ...options, includeTool: false });
    const refresh = Promise.withResolvers<Payloads>();
    getToolResultPayloads.mockReturnValueOnce(refresh.promise);
    rerender(options);
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: false });
    await settle(() => refresh.reject(new Error('offline')));
    expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: true });

    rerender({ ...options, includeTool: false });
    await tick();
    expect(result.current).toMatchObject({ isDownloadReady: true, isIncomplete: false });
  });

  it('reads a tool result with a new time once and keeps the PDF if the text is the same', async () => {
    show({ displayMessages: [reply, tool] });
    const { result, rerender } = render();
    await tick();
    show({ displayMessages: [reply, { ...tool, updatedAt: new Date(2000) }] });
    rerender(options);
    expect(result.current.isDownloadReady).toBe(false);
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
    expect(exportPdf).toHaveBeenCalledOnce();
  });

  it('does not accept a response that finishes before the new debounce fires', async () => {
    const late = Promise.withResolvers<Pdf>();
    exportPdf.mockReturnValueOnce(late.promise);
    const { result, rerender } = render();
    await tick();
    show({ displayMessages: [user, { ...reply, content: 'updated' }] });
    rerender(options);
    await settle(() => late.resolve(file(exported(0))));
    expect(result.current).toMatchObject({ isDownloadReady: false, pdfData: null });
    await tick();
    expect(exported(1)).toContain('updated');
    expect(result.current.isDownloadReady).toBe(true);
  });

  it('clears the previous PDF on a failed update and retries the current selection', async () => {
    const { result, rerender } = render();
    await tick();
    exportPdf.mockRejectedValueOnce(new Error('Render failed'));
    rerender({ ...options, includeUser: false });
    await tick(2000);
    expect(result.current).toMatchObject({
      error: 'Render failed',
      isDownloadReady: false,
      pdfData: null,
    });

    rerender({ ...options, withRole: false });
    expect(result.current.error).toBeNull();
    rerender({ ...options, includeUser: false });
    expect(result.current.error).toBe('Render failed');

    const retry = Promise.withResolvers<Pdf>();
    exportPdf.mockReturnValueOnce(retry.promise);
    await tick(1000, () => result.current.regenerate());
    await settle(() => retry.resolve(file(exported(2))));
    await tick(1000);
    expect(exportPdf).toHaveBeenCalledTimes(3);
    expect(exported(2)).toBe(exported(1));
    expect(result.current).toMatchObject({ error: null, isDownloadReady: true });
  });

  it('does not wait for projected reasoning or excluded tools', async () => {
    const omitted = { ...reply, reasoning: { contentOmitted: true } };
    const stopped = { ...reply, content: '...', id: 'stopped', reasoning: { content: 'loaded' } };
    show({ displayMessages: [omitted, stopped, tool] });
    const { result } = render({ ...options, includeTool: false });
    await tick();
    expect(getReasonings).not.toHaveBeenCalled();
    expect(getToolResultPayloads).not.toHaveBeenCalled();
    expect(exported(0)).toContain('answer');
    expect(exported(0)).toContain('...');
    expect(result.current.isDownloadReady).toBe(true);
  });

  it('uses an unsaved edit of omitted text, but a cleared text only once it is saved', async () => {
    const view = render();
    const steps = [
      { reads: 2, row: tool, stored: 'AAA', text: 'AAA' },
      { reads: 2, row: { ...tool, content: 'BBB', updatedAt: 2000 }, stored: 'AAA', text: 'BBB' },
      { reads: 4, row: { ...tool, updatedAt: 3000 }, stored: 'AAA', text: 'AAA' },
      {
        reads: 6,
        row: { ...tool, contentLength: 0, updatedAt: new Date(4000) },
        stored: '',
        text: '',
      },
    ];
    for (const { reads, row, stored, text } of steps) {
      getToolResultPayloads.mockResolvedValue({ [tool.id]: { content: stored } });
      show({ displayMessages: [row] });
      view.rerender(options);
      await tick();
      expect(await save(view)).toBe(true);
      const latest = (await savedText()).at(-1)!;
      expect(latest).toContain(`\`\`\`json\n${text}\n\`\`\``);
      expect(view.result.current).toMatchObject({
        isDownloadReady: true,
        pdfData: file(latest).pdf,
      });
      expect(getToolResultPayloads).toHaveBeenCalledTimes(reads);
    }
  });

  it('restores a grouped tool result for a shared message after a retry', async () => {
    const call = { apiName: 'search', arguments: '{}', id: 'call', identifier: 'search' };
    const dbMessages = [
      { ...user, createdAt: 1, parentId: null },
      { ...reply, createdAt: 2, parentId: user.id, tools: [call] },
      { ...tool, createdAt: 3, parentId: reply.id, plugin: call, tool_call_id: call.id },
    ];
    const displayMessages = parse(dbMessages as never).flatList;
    expect(displayMessages[1].role).toBe('assistantGroup');
    show({ dbMessages, displayMessages });
    getToolResultPayloads.mockResolvedValueOnce({});
    const { result } = render(options, displayMessages[1]);
    await tick();
    expect(getToolResultPayloads).toHaveBeenCalledWith([tool.id]);
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: true });
    expect(exportPdf).not.toHaveBeenCalled();

    const retry = Promise.withResolvers<Payloads>();
    getToolResultPayloads.mockReturnValueOnce(retry.promise);
    await settle(() => result.current.regenerate());
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: false });
    await tick(600, () => retry.resolve(payloads('AAA')));
    expect(exported(0)).toContain('AAA');
    expect(exported(0)).not.toContain('private question');
    expect(result.current).toMatchObject({ isDownloadReady: true, isIncomplete: false });
  });

  it.each([
    {
      after: { ...tool, updatedAt: new Date(1001) },
      before: tool,
      name: 'raw result with an equal length',
    },
    { after: folded(4), before: folded(3), name: 'folded result under the same parent timestamp' },
    { after: { ...tool, id: 'rerun' }, before: tool, name: 'result replaced by another row' },
  ])('requires fresh text after a change of a $name', async ({ after, before }) => {
    show({ displayMessages: [user, before, second] });
    const { result, rerender } = render();
    await tick();
    expect(result.current.isDownloadReady).toBe(true);
    expect(exported(0)).toContain('AAA');

    const refresh = Promise.withResolvers<Payloads>();
    getToolResultPayloads.mockReturnValueOnce(refresh.promise).mockImplementation(stored('BBB'));
    show({ displayMessages: [user, after, second] });
    rerender(options);
    await tick();
    expect(getToolResultPayloads).toHaveBeenLastCalledWith([expect.any(String), second.id]);
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: false });
    await settle(() => refresh.reject(new Error('offline')));
    expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: true });
    expect(exportPdf).toHaveBeenCalledOnce();

    await tick(600, () => result.current.regenerate());
    expect(exported(1)).toContain('BBB');
    expect(result.current.isDownloadReady).toBe(true);
  });

  it.each([
    {
      message: reply,
      name: 'a shared reply',
      reads: 0,
      rows: (n: number) => [{ ...reply, content: 'x'.repeat(n) }],
    },
    {
      name: 'an excluded tool',
      reads: 0,
      rows: (n: number) => [{ ...tool, contentLength: n }],
      tools: false,
    },
    { name: 'a raw tool result', reads: 1, rows: () => [tool] },
    { name: 'a folded tool result', reads: 1, rows: () => [folded()] },
    {
      name: 'the same revision sent as text',
      reads: 1,
      rows: (n: number) => [{ ...tool, updatedAt: n % 2 ? tool.updatedAt.toISOString() : 1000 }],
    },
  ])('keeps a PDF with $name ready while server snapshots arrive', async (item) => {
    const { message, reads, rows, tools = true } = item;
    const update = (n: number) => show({ displayMessages: [...rows(n), thinking('x'.repeat(n))] });
    const settings = { ...options, includeTool: tools };
    update(0);
    const { result, rerender } = render(settings, message);
    await tick();
    for (let n = 1; n <= 4; n++) {
      update(n);
      rerender(settings);
      expect(result.current.isDownloadReady).toBe(true);
      await tick(1000);
    }
    expect(exportPdf).toHaveBeenCalledOnce();
    expect(exported(0)).toContain('answer');
    expect(getToolResultPayloads).toHaveBeenCalledTimes(reads);
  });

  describe('older work', () => {
    const reopen = ({ rerender }: View) => {
      isOpen = false;
      rerender(options);
      isOpen = true;
      rerender(options);
    };
    const wait = () => {};
    const answer = (read: PromiseWithResolvers<Payloads>) => read.resolve(payloads('AAA'));
    const fail = (read: PromiseWithResolvers<Payloads>) => read.reject(new Error('late'));

    it.each([
      {
        again: toggleTools,
        early: answer,
        late: wait,
        name: 'answer from before an option change',
      },
      { again: toggleTools, early: wait, late: fail, name: 'failure from before an option change' },
      { again: reopen, early: answer, late: wait, name: 'answer for a closed tab' },
      { again: reopen, early: wait, late: fail, name: 'failure for a closed tab' },
    ])('ignores a late $name', async ({ again, early, late }) => {
      show({ displayMessages: [user, tool, second] });
      const [older, newer] = [Promise.withResolvers<Payloads>(), Promise.withResolvers<Payloads>()];
      getToolResultPayloads.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const view = render();
      await tick();
      again(view);
      await tick(1000, () => early(older));
      expect(exportPdf).not.toHaveBeenCalled();
      await tick(1000, () => newer.resolve(payloads('BBB')));
      await tick(1000, () => late(older));
      expect(view.result.current).toMatchObject({ isDownloadReady: true, isIncomplete: false });
      expect(exportPdf).toHaveBeenCalledOnce();
      expect(exported(0)).toBe(report('BBB'));
    });

    it.each([
      { leave: () => show({ displayMessages: [] }), name: 'nothing is left to export' },
      { leave: () => show({ displayMessages: [tool] }), name: 'tool text is read' },
      { leave: () => (isOpen = false), name: 'the tab is closed' },
    ])('renders no queued selection once $name', async ({ leave }) => {
      const first = Promise.withResolvers<Pdf>();
      exportPdf.mockReturnValueOnce(first.promise);
      getToolResultPayloads.mockReturnValue(new Promise(() => {}));
      const { rerender } = render();
      await tick();
      rerender({ ...options, includeUser: false });
      await tick();
      leave();
      rerender(options);
      await tick(1000, () => first.resolve(file('late')));
      expect(exportPdf).toHaveBeenCalledOnce();
    });

    it('renders no queued selection after another option change', async () => {
      const first = Promise.withResolvers<Pdf>();
      exportPdf.mockReturnValueOnce(first.promise);
      const { rerender, result } = render();
      await tick();
      rerender({ ...options, includeUser: false });
      await tick();
      rerender({ ...options, withRole: false });
      await tick(100, () => first.resolve(file('late')));
      expect(result.current.pdfData).toBeNull();
      await tick();
      expect(exportPdf).toHaveBeenCalledTimes(2);
      expect(exported(1)).toContain('private question');
      expect(result.current).toMatchObject({
        isDownloadReady: true,
        pdfData: file(exported(1)).pdf,
      });
    });

    it('uses the render in flight when its selection comes back', async () => {
      const first = Promise.withResolvers<Pdf>();
      exportPdf.mockReturnValueOnce(first.promise);
      const { rerender, result } = render();
      await tick();
      rerender({ ...options, includeUser: false });
      await tick();
      rerender(options);
      await tick();
      await tick(1000, () => first.resolve(file(exported(0))));
      expect(result.current.isDownloadReady).toBe(true);
      expect(exportPdf).toHaveBeenCalledOnce();
    });

    it('renders again after a new read interrupted a retry', async () => {
      show({ displayMessages: [tool] });
      const retry = Promise.withResolvers<Pdf>();
      exportPdf.mockRejectedValueOnce(new Error('boom')).mockReturnValueOnce(retry.promise);
      const { rerender, result } = render();
      await tick(1000);
      await settle(() => result.current.regenerate());
      show({ displayMessages: [{ ...tool, updatedAt: new Date(2000) }] });
      rerender(options);
      await tick(1000, () => retry.resolve(file('late')));
      expect(result.current).toMatchObject({ error: null, pdfData: file(exported(2)).pdf });
    });
  });

  it.each([
    { name: 'by itself', press: (_: View) => {}, reads: 1 },
    {
      name: 'at once on a retry',
      press: ({ result }: View) => result.current.regenerate(),
      reads: 2,
    },
  ])('repeats a failed read once $name, even if the browser is offline', async (item) => {
    const { press, reads } = item;
    onlineManager.setOnline(false);
    show({ displayMessages: [tool] });
    getToolResultPayloads.mockRejectedValueOnce(new Error('boom'));
    const view = render();
    await tick();
    expect(view.result.current.isIncomplete).toBe(true);
    await settle(() => press(view));
    expect(getToolResultPayloads).toHaveBeenCalledTimes(reads);
    await tick(10_000);
    await tick(10_000, () => window.dispatchEvent(new Event('visibilitychange')));
    expect(view.result.current).toMatchObject({ isDownloadReady: true, isIncomplete: false });
    expect(getToolResultPayloads).toHaveBeenCalledTimes(2);

    getToolResultPayloads.mockRejectedValueOnce(new Error('boom'));
    await settle(() => onlineManager.setOnline(true));
    expect(view.result.current).toMatchObject({ isDownloadReady: false, isIncomplete: true });
  });

  describe('check at download', () => {
    /** Click Download while the text of the included tool results is read once more. */
    const click = async () => {
      show({ displayMessages: [user, tool, second] });
      const view = render();
      await tick();
      const check = Promise.withResolvers<Payloads>();
      getToolResultPayloads.mockReturnValueOnce(check.promise);
      let done!: Promise<boolean>;
      act(() => {
        done = view.result.current.downloadPdf();
      });
      return { ...view, check, done };
    };

    describe.each(['AAA', 'BBB'] as const)('when the stored text is %s', (text) => {
      it.each([
        { meanwhile: () => {}, name: 'nothing else happens', reads: { AAA: 2, BBB: 3 } },
        {
          meanwhile: ({ rerender }: View) => rerender({ ...options, includeUser: false }),
          name: 'an option changes',
          reads: { AAA: 2, BBB: 3 },
        },
        {
          meanwhile: ({ rerender }: View) => {
            const displayMessages = [reply, { ...tool, id: 'next' }];
            show({ context: { ...topic.context, topicId: 'next' }, displayMessages });
            rerender(options);
          },
          name: 'the conversation changes',
          reads: { AAA: 3, BBB: 4 },
        },
        {
          meanwhile: toggleTools,
          name: 'tool results are read for the preview again',
          reads: { AAA: 3, BBB: 4 },
        },
      ])('saves the clicked selection once with that text if $name', async (item) => {
        const { meanwhile, reads } = item;
        const { check, done, ...view } = await click();
        meanwhile(view);
        await tick(1000);
        expect(saved).toHaveLength(0);
        getToolResultPayloads.mockImplementation(stored(text));
        await tick(1000, () => check.resolve(payloads(text)));
        expect(await done).toBe(true);
        expect(await savedText()).toEqual([report(text)]);
        expect(getToolResultPayloads).toHaveBeenCalledTimes(reads[text]);
        expect(view.result.current).toMatchObject({ isDownloadReady: true, isIncomplete: false });
      });
    });

    it('saves the clicked selection after the dialog is closed and keeps nothing of it', async () => {
      const { check, client, rerender } = await click();
      isOpen = false;
      rerender(options);
      await tick(1000, () => check.resolve(payloads('BBB')));
      expect(await savedText()).toEqual([report('BBB')]);
      expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
      expect(client.getQueryCache().getAll()).toEqual([]);
      expect(client.getMutationCache().getAll()).toEqual([]);
    });

    it('shows the newest text after an older one was saved', async () => {
      const { check, result } = await click();
      getToolResultPayloads.mockImplementation(stored('CCC'));
      await tick(1000, () => check.resolve(payloads('BBB')));
      expect(await savedText()).toEqual([report('BBB')]);
      expect(result.current).toMatchObject({
        isDownloadReady: true,
        pdfData: file(report('CCC')).pdf,
      });
    });

    it('blocks the old preview if the new text cannot be read for it', async () => {
      const { check, result } = await click();
      getToolResultPayloads.mockRejectedValue(new Error('offline'));
      await settle(() => check.resolve(payloads('BBB')));
      expect(saved).toHaveLength(1);
      expect(result.current).toMatchObject({ isDownloadReady: false, isIncomplete: true });
    });

    it.each([
      {
        finish: (check: PromiseWithResolvers<Payloads>) =>
          check.resolve(payloads('AAA', [tool.id])),
        name: 'missing for one result',
      },
      {
        finish: (check: PromiseWithResolvers<Payloads>) => check.reject(new Error('offline')),
        name: 'unreachable',
      },
    ])('saves nothing until the next click when the text is $name', async ({ finish }) => {
      const { check, done, ...view } = await click();
      await settle(() => finish(check));
      expect(await done).toBe(false);
      expect(saved).toHaveLength(0);
      expect(view.result.current.isDownloadReady).toBe(true);
      expect(await save(view)).toBe(true);
      expect(await savedText()).toEqual([report('AAA')]);
    });
  });
});

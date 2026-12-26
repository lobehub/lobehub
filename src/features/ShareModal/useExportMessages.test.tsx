import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ElementType } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ShareJSON from './ShareJSON';
import ShareText from './ShareText';

const { copyToClipboard, exportFile, getToolResultPayloads, shareData } = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  exportFile: vi.fn(),
  getToolResultPayloads: vi.fn(),
  shareData: vi.fn(),
}));

vi.mock('@lobechat/utils/client', () => ({ exportFile }));
vi.mock('@lobehub/ui', async (importOriginal) => {
  return { ...(await importOriginal<object>()), copyToClipboard };
});
vi.mock('@/services/message', () => ({ messageService: { getToolResultPayloads } }));
vi.mock('./ShareDataProvider', () => ({ useShareData: shareData }));
vi.mock('./ShareJSON/Preview', () => ({ default: () => null }));
vi.mock('./ShareText/Preview', () => ({ default: () => null }));

type Payloads = Record<string, { content: string; pluginState: object }>;

/** A tool result whose text and state are only on the server. */
const row = (contentLength: number) => ({
  content: '',
  contentLength,
  createdAt: 1000,
  id: 'lookup',
  payloadOmitted: 'render',
  role: 'tool',
  updatedAt: 1000,
});
/** A finished reply whose raw tool row is not loaded. */
const folded = (contentLength: number) => ({
  children: [
    {
      content: 'answer',
      id: 'child',
      tools: [{ id: 'call', result: { content: '', contentLength, id: 'lookup' } }],
    },
  ],
  id: 'group',
  role: 'assistantGroup',
  updatedAt: new Date(1000),
});
const show = (...dbMessages: object[]) =>
  shareData.mockReturnValue({ dbMessages, displayMessages: dbMessages, title: 'Report' });
const stored = (text: string): Payloads => ({
  lookup: { content: text, pluginState: { source: text } },
});

const settle = async (action = () => {}) => {
  await act(async () => action());
  await act(() => new Promise((resolve) => void setTimeout(resolve, 10)));
};
/** The copy button and the download button. */
const actions = () =>
  screen.getAllByRole<HTMLButtonElement>('button', { name: /shareModal\.actions/ });
const isBlocked = () => actions().every(({ disabled }) => disabled);
/** The text that both buttons export. */
const exported = async () => {
  for (const mock of [copyToClipboard, exportFile]) mock.mockClear();
  await settle(() => actions().forEach((action) => fireEvent.click(action)));
  expect(exportFile).toHaveBeenCalledOnce();
  const [text] = exportFile.mock.lastCall!;
  expect(copyToClipboard).toHaveBeenCalledExactlyOnceWith(text);
  return text;
};
/** Open a tab on a tool result. Returns how to show another revision of it. */
const open = async (Tab: ElementType, data: object) => {
  const client = new QueryClient();
  // The unused prop renders the memoized tab again, as the real data provider does.
  const tab = (row: object) => (
    <QueryClientProvider client={client}>
      <Tab row={row} />
    </QueryClientProvider>
  );
  show(data);
  const { rerender } = render(tab(data));
  expect(isBlocked()).toBe(true);
  await settle();
  return (next: object) => {
    show(next);
    rerender(tab(next));
  };
};

describe('useExportMessages', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getToolResultPayloads.mockResolvedValue(stored('AAA'));
  });

  it.each([
    { Tab: ShareText, name: 'Markdown', parts: (text: string) => [`json\n${text}\n`] },
    {
      Tab: ShareJSON,
      name: 'JSON',
      parts: (text: string) => [`"content": "${text}"`, `"source": "${text}"`],
    },
  ])('blocks the $name export until a new read succeeds', async ({ Tab, parts }) => {
    const update = await open(Tab, row(3));
    for (const part of parts('AAA')) expect(await exported()).toContain(part);

    const change = () => update(row(4));
    const reconnect = () => [false, true].forEach((online) => onlineManager.setOnline(online));
    for (const [start, text] of [
      [change, 'BBBB'],
      [reconnect, 'CCCC'],
    ] as const) {
      const read = Promise.withResolvers<Payloads>();
      getToolResultPayloads.mockReturnValueOnce(read.promise).mockResolvedValue(stored(text));
      await settle(start);
      expect(isBlocked()).toBe(true);
      await settle(() => read.reject(new Error('offline')));
      expect(isBlocked()).toBe(true);

      await waitFor(() => expect(isBlocked()).toBe(false), { timeout: 3000 });
      for (const part of parts(text)) expect(await exported()).toContain(part);
    }
  });

  it('needs the text of a folded result for Markdown only with Tool messages', async () => {
    const toggle = () => fireEvent.click(screen.getByText('shareModal.options.skillMessages'));
    const update = await open(ShareText, folded(3));
    expect(await exported()).toContain('AAA');

    toggle();
    update(folded(4));
    const withoutTools = await exported();
    expect(withoutTools).toContain('answer');
    expect(withoutTools).not.toContain('AAA');
    expect(getToolResultPayloads).toHaveBeenCalledOnce();

    getToolResultPayloads.mockResolvedValue(stored('BBB'));
    update(folded(3));
    toggle();
    expect(isBlocked()).toBe(true);
    await settle();
    expect(await exported()).toContain('BBB');
    expect(getToolResultPayloads).toHaveBeenCalledTimes(2);
  });
});

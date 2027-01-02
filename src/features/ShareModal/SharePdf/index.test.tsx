import { type UIChatMessage } from '@lobechat/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SharePdf from './index';

const { createModal, downloadPdf, regenerate, toast, useSharePdfExport } = vi.hoisted(() => ({
  createModal: vi.fn(),
  downloadPdf: vi.fn(),
  regenerate: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
  useSharePdfExport: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  return { ...(await importOriginal<object>()), createModal, toast };
});
vi.mock('@/libs/pdfjs', () => ({
  // Loads on a click. The last character of the PDF is its number of pages.
  Document: ({ children, file, onLoadSuccess }: DocumentProps) => (
    <>
      <button onClick={() => onLoadSuccess({ numPages: +file.slice(-1) })}>load</button>
      {children}
    </>
  ),
  Page: ({ pageNumber }: { pageNumber: number }) => `page ${pageNumber}`,
}));
vi.mock('./useSharePdfExport', () => ({ useSharePdfExport }));

interface DocumentProps {
  children: ReactNode;
  file: string;
  onLoadSuccess: (pdf: { numPages: number }) => void;
}

const ready = {
  downloadPdf,
  error: null as string | null,
  isDownloadReady: true,
  isEmpty: false,
  isIncomplete: false,
  messageCount: 1,
  pdfData: 'pdf' as string | null,
  regenerate,
};
const updating = { ...ready, isDownloadReady: false };
const incomplete = { ...updating, isIncomplete: true };
const failed = { ...updating, error: '', pdfData: null };

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => act(async () => fireEvent.click(button(name)));

const setup = (state: typeof ready) => {
  useSharePdfExport.mockReturnValue(state);
  return render(<SharePdf />);
};
/** Render another state without touching an option, as a store update does. */
const update =
  (state: typeof ready) =>
  ({ rerender }: Pick<ReturnType<typeof render>, 'rerender'>) => {
    useSharePdfExport.mockReturnValue(state);
    rerender(<SharePdf message={{ id: 'reply' } as UIChatMessage} />);
  };

describe('SharePdf', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each([
    { disabled: false, name: 'ready', state: ready },
    { disabled: true, name: 'updating', state: updating },
  ])('allows download and expansion only for a current PDF ($name)', ({ disabled, state }) => {
    setup(state);
    const [expand] = screen.getAllByRole<HTMLButtonElement>('button', { name: '' });
    expect(expand.disabled).toBe(disabled);
    expect(button('shareModal.actions.download').disabled).toBe(disabled);
    expect(!!screen.queryByText('shareModal.pdfUpdating')).toBe(disabled);
  });

  it.each([
    { hint: 'shareModal.pdfToolLoadError', name: 'missing tool results', state: incomplete },
    {
      hint: 'shareModal.pdfErrorDescription',
      name: 'a failed render without a message',
      state: failed,
    },
  ])('explains $name and offers a retry', async ({ hint, state }) => {
    setup(state);
    expect(screen.getByText(hint)).toBeTruthy();
    expect(screen.queryByText('shareModal.pdfUpdating')).toBeNull();
    await press('retry');
    expect(regenerate).toHaveBeenCalledOnce();
  });

  it('opens the full view on a page that the new PDF has', async () => {
    const view = setup({ ...ready, pdfData: 'old3' });
    await press('load');
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '3' } });
    expect(view.container.textContent).toContain('page 3');

    update({ ...ready, pdfData: 'new1' })(view);
    fireEvent.click(screen.getAllByRole('button', { name: '' })[0]);
    view.unmount();
    const full = render(createModal.mock.calls[0][0].content);
    await press('load');
    expect(full.container.textContent).toContain('page 1');
  });

  const refuse = (r: PromiseWithResolvers<boolean>) => r.resolve(false);
  const fail = (r: PromiseWithResolvers<boolean>) => r.reject(new Error('boom'));
  const outcomes = [
    { finish: refuse, hint: 'shareModal.pdfToolLoadError', name: 'refused' },
    { finish: fail, hint: 'shareModal.downloadFailedRetry', name: 'failed' },
  ];

  const startDownload = async () => {
    const job = Promise.withResolvers<boolean>();
    downloadPdf.mockReturnValueOnce(job.promise).mockResolvedValue(true);
    const view = setup(ready);
    await press('shareModal.actions.download');
    return { ...view, job };
  };

  it.each(outcomes)('reports a $name download and allows the next click', async (item) => {
    const { finish, hint } = item;
    const { job } = await startDownload();
    await press('shareModal.actions.download');
    expect(downloadPdf).toHaveBeenCalledOnce();
    await act(async () => finish(job));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(hint);
    expect(toast.success).not.toHaveBeenCalled();

    await press('shareModal.actions.download');
    expect(downloadPdf).toHaveBeenCalledTimes(2);
    expect(toast.success).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledOnce();
  });

  it.each(outcomes)('reports a $name download of a closed tab', async ({ finish, hint }) => {
    const { job, unmount } = await startDownload();
    unmount();
    await act(async () => finish(job));
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(hint);
  });
});

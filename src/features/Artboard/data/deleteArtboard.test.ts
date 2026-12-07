import { describe, expect, it, vi } from 'vitest';

import { deleteArtboard } from './deleteArtboard';

const trpcError = (code: string) => Object.assign(new Error(code), { data: { code } });

const deps = (remove: () => Promise<{ workIds: string[] }>) => ({
  forgetWorks: vi.fn(async () => {}),
  leave: vi.fn(),
  notify: vi.fn(),
  remove: vi.fn(remove),
});

describe('deleteArtboard', () => {
  it('deletes the board, drops its Work cards, then leaves the view and says it is gone', async () => {
    const d = deps(async () => ({ workIds: ['wk_1'] }));

    await deleteArtboard('art_1', d);

    expect(d.remove).toHaveBeenCalledWith('art_1');
    expect(d.forgetWorks).toHaveBeenCalledWith(['wk_1']);
    expect(d.leave).toHaveBeenCalledTimes(1);
    expect(d.notify).toHaveBeenCalledWith('done');
  });

  it('stays on the board and says why when the reader may not delete it', async () => {
    const d = deps(async () => {
      throw trpcError('FORBIDDEN');
    });

    await deleteArtboard('art_1', d);

    expect(d.leave).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalledWith('forbidden');
  });

  it('leaves a board someone else already deleted and says so', async () => {
    const d = deps(async () => {
      throw trpcError('NOT_FOUND');
    });

    await deleteArtboard('art_1', d);

    expect(d.leave).toHaveBeenCalledTimes(1);
    expect(d.notify).toHaveBeenCalledWith('gone');
  });

  it('stays on the board and asks to retry any other failure', async () => {
    const d = deps(async () => {
      throw new Error('network');
    });

    await deleteArtboard('art_1', d);

    expect(d.leave).not.toHaveBeenCalled();
    expect(d.forgetWorks).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalledWith('failed');
  });
});

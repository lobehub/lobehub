import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DeckSaver, type DeckSaverOptions } from './deckSaver';

const bytes = (value: number) => new Uint8Array([value]);

describe('DeckSaver', () => {
  const save = vi.fn<DeckSaverOptions['save']>();
  const create = () =>
    new DeckSaver({
      delayMs: 100,
      fileId: 'file_1',
      isConflict: (error) => (error as Error).message === 'conflict',
      isPermanent: (error) => (error as Error).message === 'too large',
      retryDelaysMs: [500],
      save,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    save.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends only the last of several quick changes', async () => {
    save.mockResolvedValue('file_2');
    const saver = create();
    saver.queue(bytes(1));
    await vi.advanceTimersByTimeAsync(60);
    saver.queue(bytes(2));
    await vi.advanceTimersByTimeAsync(100);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({
      bytes: bytes(2),
      decision: undefined,
      expectedFileId: 'file_1',
    });
    expect(saver.fileId).toBe('file_2');
    expect(saver.getStatus()).toBe('saved');
  });

  it('sends a change made during a save afterwards, on top of the new file', async () => {
    let finish!: (fileId: string) => void;
    save.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    save.mockResolvedValueOnce('file_3');
    const saver = create();
    saver.queue(bytes(1), ['a']);
    const flushed = saver.flush();
    saver.queue(bytes(2), ['b']);
    finish('file_2');
    await flushed;

    expect(save.mock.calls.map(([params]) => params)).toEqual([
      { bytes: bytes(1), decision: { accepted: ['a'] }, expectedFileId: 'file_1' },
      { bytes: bytes(2), decision: { accepted: ['b'] }, expectedFileId: 'file_2' },
    ]);
    expect(saver.hasUnsavedChanges()).toBe(false);
  });

  it('keeps a failed change, with its decision, and tries again', async () => {
    save.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('file_2');
    const saver = create();
    saver.queue(bytes(1), ['a']);
    await saver.flush();
    expect(saver.getStatus()).toBe('error');
    expect(saver.hasUnsavedChanges()).toBe(true);

    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenLastCalledWith({
      bytes: bytes(1),
      decision: { accepted: ['a'] },
      expectedFileId: 'file_1',
    });
    expect(saver.getStatus()).toBe('saved');
  });

  it('stops at a conflict and never overwrites the newer version', async () => {
    save.mockRejectedValue(new Error('conflict'));
    const saver = create();
    saver.queue(bytes(1));
    await saver.flush();
    saver.queue(bytes(2));
    await vi.advanceTimersByTimeAsync(60_000);
    await saver.flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.getStatus()).toBe('conflict');
    expect(saver.getUnsavedBytes()).toEqual(bytes(2));
  });

  it('takes over changes that were not handed over yet when it has to settle', async () => {
    save.mockResolvedValue('file_2');
    const saver = create();
    const read = vi.fn().mockResolvedValue(bytes(7));
    let typing = true;
    saver.attach({
      // A keystroke still on its way only shows as a change once it is through.
      flushInput: async () => {
        if (typing) saver.setEditing(true);
        typing = false;
      },
      save: read,
    });
    expect(saver.getStatus()).toBe('saved');

    await saver.settle();

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ bytes: bytes(7) }));
    expect(saver.getStatus()).toBe('saved');
    await saver.settle();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('is not "saved" while the user keeps editing during a save', async () => {
    save.mockResolvedValue('file_2');
    const saver = create();
    saver.queue(bytes(1));
    saver.setEditing(true);
    await saver.flush();
    expect(saver.getStatus()).toBe('dirty');
  });

  it('does not repeat a save that would fail the same way, but tries the next change', async () => {
    save.mockRejectedValueOnce(new Error('too large')).mockResolvedValueOnce('file_2');
    const saver = create();
    saver.queue(bytes(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(saver.getFailure()).toBe('stopped');

    saver.queue(bytes(2));
    await vi.advanceTimersByTimeAsync(100);
    expect(saver.getStatus()).toBe('saved');
    expect(saver.getFailure()).toBeUndefined();
  });
});

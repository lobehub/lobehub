import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { finishSaving, waitForClosingSaves } from './closingSaves';
import { DeckSaver, type DeckSaverOptions } from './deckSaver';

const change = new Uint8Array([1]);

const asksBeforeClosing = () => {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('closing saves', () => {
  const save = vi.fn<DeckSaverOptions['save']>();
  const onFailed = vi.fn();
  const closed = () => {
    const saver = new DeckSaver({
      fileId: 'file_1',
      isConflict: (error) => (error as Error).message === 'conflict',
      retryDelaysMs: [500],
      save,
    });
    saver.queue(change);
    return { done: finishSaving(saver, onFailed), saver };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    save.mockReset();
    onFailed.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the tab, and a reopened deck, until the last change is stored', async () => {
    let finish!: (fileId: string) => void;
    save.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { done } = closed();
    expect(asksBeforeClosing()).toBe(true);

    const reopened = vi.fn();
    void waitForClosingSaves().then(reopened);
    await vi.advanceTimersByTimeAsync(1000);
    expect(reopened).not.toHaveBeenCalled();

    finish('file_2');
    await done;
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened).toHaveBeenCalledWith(true);
    expect(asksBeforeClosing()).toBe(false);
    expect(onFailed).not.toHaveBeenCalled();
  });

  it('lets the tab go although the closing editor reported changes to the end', async () => {
    save.mockResolvedValue('file_2');
    const saver = new DeckSaver({ fileId: 'file_1', isConflict: () => false, save });
    saver.setEditing(true);
    saver.attach({
      flushInput: async () => {},
      save: async () => {
        saver.setEditing(true);
        return change;
      },
    });
    const collected = saver.collectPending().finally(() => saver.setEditing(false));
    await finishSaving(saver, onFailed);
    await collected;

    expect(save).toHaveBeenCalledTimes(1);
    expect(asksBeforeClosing()).toBe(false);
  });

  it('tells once while it keeps trying, and lets go when it worked', async () => {
    save.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    save.mockResolvedValueOnce('file_2');
    closed();
    await vi.advanceTimersByTimeAsync(600);
    expect(onFailed.mock.calls).toEqual([['retrying']]);
    expect(asksBeforeClosing()).toBe(true);

    await vi.advanceTimersByTimeAsync(600);
    expect(save).toHaveBeenCalledTimes(3);
    expect(asksBeforeClosing()).toBe(false);
  });

  it('reports a change that can no longer be stored and stops holding the tab', async () => {
    save.mockRejectedValueOnce(new Error('conflict'));
    const { done, saver } = closed();
    await done;
    expect(onFailed.mock.calls).toEqual([['stopped']]);
    expect(saver.getUnsavedBytes()).toEqual(change);
    expect(asksBeforeClosing()).toBe(false);
  });
});

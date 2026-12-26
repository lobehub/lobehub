import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PasteHold } from './pasteHold';

const key = (code: string, phase: 'down' | 'up'): ViewerInput => ({ code, phase, t: 'key' });
const paste = [
  key('MetaLeft', 'down'),
  key('KeyV', 'down'),
  key('KeyV', 'up'),
  key('MetaLeft', 'up'),
];

describe('dictation paste ordering', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refuses an overlapping paste and allows retry after the first acknowledgement', async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const sendFirst = vi.fn(() => first.promise);
    const sendSecond = vi.fn(() => second.promise);
    const preparePaste = vi.fn().mockReturnValueOnce(sendFirst).mockReturnValueOnce(sendSecond);
    const sent: ViewerInput[] = [];
    const onPasteBusy = vi.fn();
    const hold = new PasteHold({
      delivery: () => undefined,
      onPasteBusy,
      preparePaste,
      send: (input) => sent.push(input),
    });
    for (const input of [...paste, ...paste]) hold.push(input);
    expect(preparePaste).toHaveBeenCalledTimes(1);
    expect(onPasteBusy).toHaveBeenCalledOnce();
    expect(sendFirst).toHaveBeenCalledOnce();
    expect(sendSecond).not.toHaveBeenCalled();
    expect(sent).toEqual([paste[0]]);

    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([...paste, paste[0], paste[2], paste[3]]);
    expect(sendSecond).not.toHaveBeenCalled();
    for (const input of paste) hold.push(input);
    expect(preparePaste).toHaveBeenCalledTimes(2);
    expect(sendSecond).toHaveBeenCalledOnce();
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([...paste, paste[0], paste[2], paste[3], ...paste]);
  });

  it('does not forward a paste rejected by the remote Mac, and releases the modifier', async () => {
    const sent: ViewerInput[] = [];
    const hold = new PasteHold({
      delivery: () => undefined,
      preparePaste: () => () => Promise.reject(new Error('stream ended')),
      send: (input) => sent.push(input),
    });
    for (const input of paste) hold.push(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([paste[0], paste[2], paste[3]]);
  });

  it('reports a paste timeout and never forwards it after a late acknowledgement', async () => {
    const delivery = Promise.withResolvers<void>();
    const onPasteTimeout = vi.fn();
    const sent: ViewerInput[] = [];
    const hold = new PasteHold({
      delivery: () => undefined,
      onPasteTimeout,
      preparePaste: () => () => delivery.promise,
      send: (input) => sent.push(input),
    });
    for (const input of paste) hold.push(input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(onPasteTimeout).toHaveBeenCalledOnce();
    delivery.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([paste[0], paste[2], paste[3]]);
  });
});

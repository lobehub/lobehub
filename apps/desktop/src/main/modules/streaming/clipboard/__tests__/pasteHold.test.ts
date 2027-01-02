import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PasteHold } from '../pasteHold';

const key = (code: string, phase: 'down' | 'up'): ViewerInput => ({ code, phase, t: 'key' });
const PASTE = [
  key('MetaLeft', 'down'),
  key('KeyV', 'down'),
  key('KeyV', 'up'),
  key('MetaLeft', 'up'),
];

describe('PasteHold', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = (delivery?: Promise<void>) => {
    const sent: ViewerInput[] = [];
    const hold = new PasteHold({ delivery: () => delivery, send: (input) => sent.push(input) });
    return { hold, sent };
  };

  it('holds ⌘V and everything after it until the clipboard is there, in order', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { hold, sent } = setup(promise);
    const input = [...PASTE, key('Enter', 'down')];
    for (const item of input) hold.push(item);
    expect(sent).toEqual([key('MetaLeft', 'down')]);

    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(input);
  });

  it('holds a PC paste, which ⌘V reaches as Ctrl+V, and leaves Ctrl alone towards a Mac', async () => {
    const toPc = [
      key('ControlRight', 'down'),
      key('KeyV', 'down'),
      key('KeyV', 'up'),
      key('ControlRight', 'up'),
    ];
    const { promise, resolve } = Promise.withResolvers<void>();
    const pc = setup(promise);
    pc.hold.setRemotePlatform('win32');
    for (const item of toPc) pc.hold.push(item);
    expect(pc.sent).toEqual([key('ControlRight', 'down')]);
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(pc.sent).toEqual(toPc);

    const mac = setup(new Promise(() => {}));
    mac.hold.setRemotePlatform(undefined);
    for (const item of toPc) mac.hold.push(item);
    expect(mac.sent).toEqual(toPc);
  });

  it('cancels the paste after three seconds instead of pasting the old clipboard', async () => {
    const { hold, sent } = setup(new Promise(() => {}));
    for (const item of PASTE) hold.push(item);
    await vi.advanceTimersByTimeAsync(2900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toEqual(
      PASTE.filter(
        (input) => !(input.t === 'key' && input.code === 'KeyV' && input.phase === 'down'),
      ),
    );
  });

  it('passes typing, clicks and shortcuts straight on otherwise', () => {
    const delivering = setup(new Promise(() => {}));
    const plain: ViewerInput[] = [
      key('MetaLeft', 'down'),
      key('MetaLeft', 'up'),
      key('KeyV', 'down'),
      key('KeyV', 'up'),
      { button: 'left', phase: 'down', t: 'mouse', x: 0.5, y: 0.5 },
    ];
    for (const item of plain) delivering.hold.push(item);
    expect(delivering.sent).toEqual(plain);

    const idle = setup();
    for (const item of PASTE) idle.hold.push(item);
    expect(idle.sent).toEqual(PASTE);
  });

  it('drops what it holds when the session ends', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { hold, sent } = setup(promise);
    for (const item of PASTE) hold.push(item);
    hold.close();
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([key('MetaLeft', 'down')]);
  });
});

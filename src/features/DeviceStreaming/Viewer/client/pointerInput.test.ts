import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { attachPointerInput } from './pointerInput';

describe('attachPointerInput touches', () => {
  it('uses the locator for a picture that is not shown flat, and ignores a press off it', () => {
    const canvas = document.createElement('canvas');
    canvas.setPointerCapture = () => {};
    const sent: ViewerInput[] = [];
    let point: { x: number; y: number } | undefined = { x: 0.25, y: 0.75 };
    const input = attachPointerInput(canvas, {
      isDisplay: () => false,
      locate: () => (_event, clamp) => point ?? (clamp ? { x: 0, y: 0 } : undefined),
      sendInput: (message) => sent.push(message),
    });
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1 }));
    point = undefined;
    canvas.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 2 }));
    input.detach();
    expect(sent).toEqual([
      { phase: 'down', points: [{ x: 0.25, y: 0.75 }], t: 'touch' },
      { phase: 'up', points: [{ x: 0, y: 0 }], t: 'touch' },
    ]);
  });
});

describe('attachPointerInput keys', () => {
  let canvas: HTMLCanvasElement;
  let button: HTMLButtonElement;
  let sent: ViewerInput[];
  let input: ReturnType<typeof attachPointerInput>;

  beforeEach(() => {
    canvas = document.createElement('canvas');
    button = document.createElement('button');
    document.body.append(canvas, button);
    sent = [];
    input = attachPointerInput(canvas, {
      isDisplay: () => true,
      sendInput: (message) => sent.push(message),
    });
  });

  afterEach(() => {
    input.detach();
    canvas.remove();
    button.remove();
  });

  const key = (
    target: EventTarget,
    type: 'keydown' | 'keyup',
    code: string,
    modifiers: Pick<KeyboardEventInit, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'> = {},
  ) => target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, code, ...modifiers }));

  it('releases a forwarded key whose keyup lands on a toolbar control', () => {
    key(canvas, 'keydown', 'ShiftLeft', { shiftKey: true });
    key(button, 'keyup', 'ShiftLeft');
    expect(sent).toEqual([
      { code: 'ShiftLeft', phase: 'down', t: 'key' },
      { code: 'ShiftLeft', phase: 'up', t: 'key' },
    ]);
  });

  it('releases a key pressed with ⌘ when ⌘ is let go, since macOS never sends its keyup', () => {
    key(canvas, 'keydown', 'MetaLeft', { metaKey: true });
    key(canvas, 'keydown', 'ShiftLeft', { metaKey: true, shiftKey: true });
    key(canvas, 'keydown', 'KeyW', { metaKey: true, shiftKey: true });
    key(canvas, 'keyup', 'MetaLeft', { shiftKey: true });
    expect(sent.slice(3)).toEqual([
      { code: 'KeyW', phase: 'up', t: 'key' },
      { code: 'MetaLeft', phase: 'up', t: 'key' },
    ]);
    key(canvas, 'keyup', 'ShiftLeft');
    expect(sent.at(-1)).toEqual({ code: 'ShiftLeft', phase: 'up', t: 'key' });
  });

  it('releases every held key when the window loses focus', () => {
    key(canvas, 'keydown', 'MetaLeft', { metaKey: true });
    key(canvas, 'keydown', 'KeyC', { metaKey: true });
    window.dispatchEvent(new Event('blur'));
    expect(sent.slice(2)).toEqual([
      { code: 'MetaLeft', phase: 'up', t: 'key' },
      { code: 'KeyC', phase: 'up', t: 'key' },
    ]);
    // Nothing is left to release afterwards.
    window.dispatchEvent(new Event('blur'));
    expect(sent).toHaveLength(4);
  });

  it('releases held keys to the current source before switching, which may be refused', () => {
    key(canvas, 'keydown', 'ShiftLeft', { shiftKey: true });
    input.reset();
    expect(sent.at(-1)).toEqual({ code: 'ShiftLeft', phase: 'up', t: 'key' });
    key(button, 'keyup', 'ShiftLeft');
    expect(sent).toHaveLength(2);
  });

  it('presses ⌘ into the stream when a key arrives with ⌘ already down elsewhere', () => {
    key(canvas, 'keydown', 'KeyW', { metaKey: true });
    expect(sent).toEqual([
      { code: 'MetaLeft', phase: 'down', t: 'key' },
      { code: 'KeyW', phase: 'down', t: 'key' },
    ]);
  });

  it('lets go of a modifier the next key shows is no longer down', () => {
    key(canvas, 'keydown', 'KeyW', { metaKey: true });
    key(canvas, 'keydown', 'KeyA');
    expect(sent.slice(2)).toEqual([
      { code: 'KeyW', phase: 'up', t: 'key' },
      { code: 'MetaLeft', phase: 'up', t: 'key' },
      { code: 'KeyA', phase: 'down', t: 'key' },
    ]);
  });

  it('presses ⌘ into the stream before a ⌘-click', () => {
    canvas.width = 100;
    canvas.height = 100;
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    canvas.setPointerCapture = () => {};
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: 50,
        clientY: 50,
        metaKey: true,
      }),
    );
    expect(sent[0]).toEqual({ code: 'MetaLeft', phase: 'down', t: 'key' });
    expect(sent[1]).toMatchObject({ button: 'left', phase: 'down', t: 'mouse' });
  });

  it('keeps keys pressed in the title bar out of the stream', () => {
    key(button, 'keydown', 'KeyA');
    key(button, 'keyup', 'KeyA');
    expect(sent).toEqual([]);
  });
});

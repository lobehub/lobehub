import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { attachPointerInput } from './pointerInput';

describe('attachPointerInput keys', () => {
  let canvas: HTMLCanvasElement;
  let button: HTMLButtonElement;
  let sent: ViewerInput[];
  let detach: () => void;

  beforeEach(() => {
    canvas = document.createElement('canvas');
    button = document.createElement('button');
    document.body.append(canvas, button);
    sent = [];
    detach = attachPointerInput(canvas, {
      isDisplay: () => true,
      sendInput: (input) => sent.push(input),
    }).detach;
  });

  afterEach(() => {
    detach();
    canvas.remove();
    button.remove();
  });

  const key = (target: EventTarget, type: 'keydown' | 'keyup', code: string) =>
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, code }));

  it('releases a forwarded key whose keyup lands on a toolbar control', () => {
    key(canvas, 'keydown', 'ShiftLeft');
    key(button, 'keyup', 'ShiftLeft');
    expect(sent).toEqual([
      { code: 'ShiftLeft', phase: 'down', t: 'key' },
      { code: 'ShiftLeft', phase: 'up', t: 'key' },
    ]);
  });

  it('releases every held key when the window loses focus', () => {
    key(canvas, 'keydown', 'MetaLeft');
    key(canvas, 'keydown', 'KeyC');
    window.dispatchEvent(new Event('blur'));
    expect(sent.slice(2)).toEqual([
      { code: 'MetaLeft', phase: 'up', t: 'key' },
      { code: 'KeyC', phase: 'up', t: 'key' },
    ]);
    // Nothing is left to release afterwards.
    window.dispatchEvent(new Event('blur'));
    expect(sent).toHaveLength(4);
  });

  it('keeps keys pressed in the title bar out of the stream', () => {
    key(button, 'keydown', 'KeyA');
    key(button, 'keyup', 'KeyA');
    expect(sent).toEqual([]);
  });
});

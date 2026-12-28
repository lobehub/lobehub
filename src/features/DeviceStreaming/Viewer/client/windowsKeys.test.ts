import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';
import { describe, expect, it } from 'vitest';

import { createWindowsKeys } from './windowsKeys';

const key = (code: string, phase: 'down' | 'up' = 'down'): ViewerInput => ({
  code,
  phase,
  t: 'key',
});

const run = (...inputs: ViewerInput[]) => {
  const sent: string[] = [];
  const keys = createWindowsKeys((input) =>
    sent.push(input.t === 'key' ? `${input.code}:${input.phase}` : input.t),
  );
  for (const input of inputs) keys.send(input);
  return { keys, sent };
};

describe('createWindowsKeys', () => {
  it('holds Ctrl for ⌘, so ⌘C copies on Windows', () => {
    expect(
      run(key('MetaLeft'), key('KeyC'), key('KeyC', 'up'), key('MetaLeft', 'up')).sent,
    ).toEqual(['ControlRight:down', 'KeyC:down', 'KeyC:up', 'ControlRight:up']);
  });

  it('passes Control, Option and Shift through as Ctrl, Alt and Shift', () => {
    expect(run(key('ControlLeft'), key('AltLeft'), key('ShiftLeft'), key('KeyA')).sent).toEqual([
      'ControlLeft:down',
      'AltLeft:down',
      'ShiftLeft:down',
      'KeyA:down',
    ]);
  });

  it('turns ⌘Tab into Alt+Tab and keeps Alt down until ⌘ is let go, so repeated Tabs cycle', () => {
    expect(
      run(
        key('MetaLeft'),
        key('Tab'),
        key('Tab', 'up'),
        key('Tab'),
        key('Tab', 'up'),
        key('MetaLeft', 'up'),
      ).sent,
    ).toEqual([
      'ControlRight:down',
      'ControlRight:up',
      'AltLeft:down',
      'Tab:down',
      'Tab:up',
      'Tab:down',
      'Tab:up',
      'AltLeft:up',
    ]);
  });

  it('turns ⌘Space into a tap of the Windows key and swallows the Space', () => {
    expect(
      run(key('MetaLeft'), key('Space'), key('Space', 'up'), key('MetaLeft', 'up')).sent,
    ).toEqual(['ControlRight:down', 'ControlRight:up', 'MetaLeft:down', 'MetaLeft:up']);
  });

  it('holds Ctrl again for a shortcut typed after ⌘Space while ⌘ is still down', () => {
    expect(
      run(key('MetaLeft'), key('Space'), key('Space', 'up'), key('KeyV'), key('MetaLeft', 'up'))
        .sent,
    ).toEqual([
      'ControlRight:down',
      'ControlRight:up',
      'MetaLeft:down',
      'MetaLeft:up',
      'ControlRight:down',
      'KeyV:down',
      'ControlRight:up',
    ]);
  });

  it('releases Ctrl only when the last ⌘ key is let go', () => {
    expect(
      run(key('MetaLeft'), key('MetaRight'), key('MetaLeft', 'up'), key('MetaRight', 'up')).sent,
    ).toEqual(['ControlRight:down', 'ControlRight:up']);
  });

  it('leaves mouse and wheel input alone', () => {
    const inputs: ViewerInput[] = [
      { button: 'left', phase: 'down', t: 'mouse', x: 0.5, y: 0.5 },
      { dx: 0, dy: 10, t: 'wheel', x: 0.5, y: 0.5 },
    ];
    expect(run(...inputs).sent).toEqual(['mouse', 'wheel']);
  });

  it('taps the Windows key once while ⌘Space is held and Space repeats', () => {
    expect(
      run(
        key('MetaLeft'),
        key('Space'),
        key('Space'),
        key('Space'),
        key('Space', 'up'),
        key('MetaLeft', 'up'),
      ).sent,
    ).toEqual(['ControlRight:down', 'ControlRight:up', 'MetaLeft:down', 'MetaLeft:up']);
  });

  it("taps Caps Lock for each of the Mac's Caps Lock events, which only say on and off", () => {
    // Chromium on macOS sends keydown when Caps Lock turns on and keyup when it turns off;
    // Windows toggles on every press, so each event becomes a whole press.
    expect(run(key('CapsLock'), key('CapsLock', 'up')).sent).toEqual([
      'CapsLock:down',
      'CapsLock:up',
      'CapsLock:down',
      'CapsLock:up',
    ]);
  });
});

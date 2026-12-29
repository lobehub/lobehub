import type { DisplayInput } from '@lobechat/electron-mac-stream';
import { describe, expect, it, vi } from 'vitest';

import { windowsScanCodeForCode } from '../../input/windowsScanCodes';
import { applyDisplayInput } from '../displayInputBridge';

const fakeInput = () => ({
  button: vi.fn(),
  close: vi.fn(),
  key: vi.fn(),
  move: vi.fn(),
  wheel: vi.fn(),
});

describe('applyDisplayInput', () => {
  it('passes mouse buttons, moves and wheel through at their 0..1 points', () => {
    const input = fakeInput();
    applyDisplayInput(input as DisplayInput, {
      button: 'right',
      phase: 'down',
      s: 1,
      t: 'mouse',
      x: 0.2,
      y: 0.4,
    });
    applyDisplayInput(input as DisplayInput, { s: 2, t: 'mouse-move', x: 0.3, y: 0.5 });
    applyDisplayInput(input as DisplayInput, { dx: 0, dy: 120, s: 3, t: 'wheel', x: 0.3, y: 0.5 });
    expect(input.button).toHaveBeenCalledWith('right', 'down', 0.2, 0.4);
    expect(input.move).toHaveBeenCalledWith(0.3, 0.5);
    expect(input.wheel).toHaveBeenCalledWith(0, 120, 0.3, 0.5);
  });

  it('sends physical keys as macOS key codes and drops keys the Mac lacks', () => {
    const input = fakeInput();
    applyDisplayInput(input as DisplayInput, { code: 'KeyA', phase: 'down', s: 1, t: 'key' });
    applyDisplayInput(input as DisplayInput, { code: 'MetaLeft', phase: 'up', s: 2, t: 'key' });
    applyDisplayInput(input as DisplayInput, {
      code: 'AudioVolumeUp',
      phase: 'down',
      s: 3,
      t: 'key',
    });
    expect(input.key.mock.calls).toEqual([
      [0x00, 'down'],
      [55, 'up'],
    ]);
  });

  it('drives the left button with a one-finger touch and ignores Simulator buttons', () => {
    const input = fakeInput();
    applyDisplayInput(input as DisplayInput, {
      phase: 'down',
      points: [{ x: 0.1, y: 0.1 }],
      s: 1,
      t: 'touch',
    });
    applyDisplayInput(input as DisplayInput, {
      phase: 'move',
      points: [{ x: 0.2, y: 0.1 }],
      s: 2,
      t: 'touch',
    });
    applyDisplayInput(input as DisplayInput, {
      phase: 'up',
      points: [{ x: 0.2, y: 0.1 }],
      s: 3,
      t: 'touch',
    });
    applyDisplayInput(input as DisplayInput, { name: 'home', phase: 'down', s: 4, t: 'button' });
    expect(input.button.mock.calls).toEqual([
      ['left', 'down', 0.1, 0.1],
      ['left', 'up', 0.2, 0.1],
    ]);
    expect(input.move).toHaveBeenCalledWith(0.2, 0.1);
  });

  it("sends Windows scan codes when given the Windows publisher's key mapping", () => {
    const input = fakeInput();
    applyDisplayInput(
      input as DisplayInput,
      { code: 'ArrowUp', phase: 'down', s: 1, t: 'key' },
      windowsScanCodeForCode,
    );
    applyDisplayInput(
      input as DisplayInput,
      { code: 'KeyA', phase: 'up', s: 2, t: 'key' },
      windowsScanCodeForCode,
    );
    expect(input.key.mock.calls).toEqual([
      [0xe048, 'down'],
      [0x1e, 'up'],
    ]);
  });
});

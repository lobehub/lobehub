import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';
import { describe, expect, it, vi } from 'vitest';

import { applySimulatorInput } from '../simulatorInputBridge';

const fakeInput = () => ({
  button: vi.fn(),
  close: vi.fn(),
  hinge: vi.fn(),
  key: vi.fn(),
  touch: vi.fn(),
});

describe('applySimulatorInput', () => {
  it('forwards touches, buttons and mapped keys', () => {
    const input = fakeInput();
    applySimulatorInput(input, { phase: 'down', points: [{ x: 0.5, y: 0.5 }], s: 1, t: 'touch' });
    applySimulatorInput(input, { name: 'home', phase: 'up', s: 2, t: 'button' });
    applySimulatorInput(input, { code: 'KeyB', phase: 'down', s: 3, t: 'key' });
    expect(input.touch).toHaveBeenCalledWith('down', [{ x: 0.5, y: 0.5 }], undefined);
    expect(input.button).toHaveBeenCalledWith('home', 'up');
    expect(input.key).toHaveBeenCalledWith(0x05, 'down');
  });

  it('sends touches to the display a foldable shows, turned with its picture', () => {
    const input = fakeInput();
    const touch: InputMessage = {
      phase: 'down',
      points: [{ x: 0.8, y: 0.6 }],
      s: 1,
      t: 'touch',
    };
    applySimulatorInput(input, touch, { screenId: 1, sideways: false });
    expect(input.touch).toHaveBeenLastCalledWith('down', [{ x: 0.8, y: 0.6 }], 1);
    applySimulatorInput(input, touch, { screenId: 3, sideways: true });
    const [, [point], screenId] = input.touch.mock.lastCall!;
    expect(screenId).toBe(3);
    expect(point.x).toBeCloseTo(0.6);
    expect(point.y).toBeCloseTo(0.2);
  });

  it('ignores keys without a HID usage and desktop-only mouse input', () => {
    const input = fakeInput();
    applySimulatorInput(input, { code: 'MediaPlayPause', phase: 'down', s: 1, t: 'key' });
    applySimulatorInput(input, { s: 2, t: 'mouse-move', x: 0.1, y: 0.1 });
    expect(input.key).not.toHaveBeenCalled();
    expect(input.touch).not.toHaveBeenCalled();
  });
});

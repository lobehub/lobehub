import { describe, expect, it, vi } from 'vitest';

import { applySimulatorInput } from '../simulatorInputBridge';

const fakeInput = () => ({ button: vi.fn(), close: vi.fn(), key: vi.fn(), touch: vi.fn() });

describe('applySimulatorInput', () => {
  it('forwards touches, buttons and mapped keys', () => {
    const input = fakeInput();
    applySimulatorInput(input, { phase: 'down', points: [{ x: 0.5, y: 0.5 }], s: 1, t: 'touch' });
    applySimulatorInput(input, { name: 'home', phase: 'up', s: 2, t: 'button' });
    applySimulatorInput(input, { code: 'KeyB', phase: 'down', s: 3, t: 'key' });
    expect(input.touch).toHaveBeenCalledWith('down', [{ x: 0.5, y: 0.5 }]);
    expect(input.button).toHaveBeenCalledWith('home', 'up');
    expect(input.key).toHaveBeenCalledWith(0x05, 'down');
  });

  it('ignores keys without a HID usage and desktop-only mouse input', () => {
    const input = fakeInput();
    applySimulatorInput(input, { code: 'MediaPlayPause', phase: 'down', s: 1, t: 'key' });
    applySimulatorInput(input, { s: 2, t: 'mouse-move', x: 0.1, y: 0.1 });
    expect(input.key).not.toHaveBeenCalled();
    expect(input.touch).not.toHaveBeenCalled();
  });
});

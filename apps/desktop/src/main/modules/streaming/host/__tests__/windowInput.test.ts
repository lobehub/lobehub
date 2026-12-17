import type { DisplayInput } from '@lobechat/electron-mac-stream';
import { describe, expect, it, vi } from 'vitest';

import { windowInput } from '../windowInput';

const display = { height: 1000, width: 2000, x: 0, y: 0 };

const setup = (frame: { height: number; width: number; x: number; y: number } | null) => {
  const input = {
    button: vi.fn(),
    close: vi.fn(),
    key: vi.fn(),
    move: vi.fn(),
    wheel: vi.fn(),
  } satisfies DisplayInput;
  const focus = vi.fn();
  const mapped = windowInput(input, { display, focus, frame: () => frame });
  return { focus, input, mapped };
};

describe('windowInput', () => {
  it('maps a point of the window picture onto the main display where the window is now', () => {
    const { input, mapped } = setup({ height: 400, width: 800, x: 200, y: 100 });
    mapped.move(0.5, 0.5);
    expect(input.move).toHaveBeenCalledWith(0.3, 0.3);
    mapped.wheel(0, 10, 1, 1);
    expect(input.wheel).toHaveBeenCalledWith(0, 10, 0.5, 0.5);
  });

  it('brings the window to the front before a press so clicks and keys reach it', () => {
    const { focus, input, mapped } = setup({ height: 400, width: 800, x: 200, y: 100 });
    mapped.button('left', 'down', 0, 0);
    mapped.button('left', 'up', 0, 0);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus.mock.invocationCallOrder[0]).toBeLessThan(
      input.button.mock.invocationCallOrder[0],
    );
    expect(input.button).toHaveBeenCalledWith('left', 'down', 0.1, 0.1);
  });

  it('drops pointer input once the window is gone and still passes keys', () => {
    const { input, mapped } = setup(null);
    mapped.move(0.5, 0.5);
    mapped.button('left', 'down', 0.5, 0.5);
    mapped.key(13, 'down');
    expect(input.move).not.toHaveBeenCalled();
    expect(input.button).not.toHaveBeenCalled();
    expect(input.key).toHaveBeenCalledWith(13, 'down');
  });
});

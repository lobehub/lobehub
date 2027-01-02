// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useSingleLine } from './useSingleLine';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('measures and reshapes a bubble without additional React renders', () => {
  let resize: () => void;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );

  const element = document.createElement('div');
  element.style.cssText = 'font-size: 16px; padding: 8px 16px';
  document.body.append(element);
  let height = 40;
  Object.defineProperty(element, 'clientHeight', { get: () => height });
  const ref = { current: element };
  let renders = 0;
  const { unmount } = renderHook(() => {
    renders += 1;
    useSingleLine(ref, true);
  });

  expect(renders).toBe(1);
  expect(element.style.borderRadius).toBe('999px');
  height = 64;
  act(() => resize());
  expect(element.style.borderRadius).toBe('');
  expect(renders).toBe(1);
  height = 40;
  act(() => resize());
  expect(element.style.borderRadius).toBe('999px');
  unmount();
  expect(element.style.borderRadius).toBe('');
  element.remove();
});

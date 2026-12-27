import { act, renderHook } from '@testing-library/react';
import { createElement, type PointerEvent, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { BoardModel } from '../model';
import { artboardActions } from '../store';
import type { SavedPlace } from './place';
import { PlaceStorageProvider } from './PlaceStorage';
import { SAVE_IDLE_MS } from './useSavePlace';
import { useViewport } from './useViewport';

const pages = [{ id: 'p1' }, { id: 'p2' }];
const boardOn = (pageId: string) =>
  ({
    boardById: {},
    bounds: { maxX: 2000, maxY: 1000, minX: 0, minY: 0 },
    groups: [],
    pageId,
    pages,
  }) as unknown as BoardModel;

const open = (saved: SavedPlace | null, pageId = saved?.page ?? 'p1') => {
  const el = document.createElement('div');
  Object.defineProperties(el, { clientHeight: { value: 800 }, clientWidth: { value: 1200 } });
  Object.assign(el, { setPointerCapture: vi.fn() });
  const ref = { current: el };
  const write = vi.fn();
  const storage = { read: () => saved, write };
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(PlaceStorageProvider, { children, value: storage });
  const hook = renderHook(
    (props: { pageId: string }) => useViewport(ref, boardOn(props.pageId), () => {}),
    { initialProps: { pageId }, wrapper },
  );
  const pointer = (type: 'onPointerDown' | 'onPointerMove' | 'onPointerUp', x: number) =>
    act(() =>
      hook.result.current.handlers[type]({
        button: 0,
        clientX: x,
        clientY: 0,
        currentTarget: el,
        pointerId: 1,
        target: el,
      } as unknown as PointerEvent<HTMLDivElement>),
    );
  const wheel = (init: WheelEventInit) =>
    act(() => el.dispatchEvent(new WheelEvent('wheel', init)));
  return { hook, pointer, wheel, write };
};

const rest = (ms = SAVE_IDLE_MS) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  artboardActions.reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opens at the saved place and writes nothing until it changes', () => {
  const { hook, write } = open({ page: 'p2', view: '500_300_1.39' });

  expect(hook.result.current.view.k).toBe(1.39);
  expect(hook.result.current.view.x).toBeCloseTo(600 - 500 * 1.39);
  expect(hook.result.current.view.y).toBeCloseTo(400 - 300 * 1.39);
  rest(5000);
  expect(write).not.toHaveBeenCalled();
});

it('writes once after a run of wheel events has come to rest', () => {
  const { hook, wheel, write } = open(null);
  for (let i = 0; i < 50; i += 1) {
    wheel({ deltaX: 10, deltaY: 4 });
    rest(16);
  }
  expect(write).not.toHaveBeenCalled();

  rest();

  expect(write).toHaveBeenCalledTimes(1);
  const { k, x } = hook.result.current.view;
  const [cx, , savedK] = write.mock.calls[0][0].view.split('_').map(Number);
  expect(write.mock.calls[0][0].page).toBe('p1');
  expect(savedK).toBeCloseTo(k, 4);
  expect(cx).toBeCloseTo((600 - x) / k, 0);
});

it('does not write while the canvas is held, however long the pointer rests', () => {
  const { pointer, write } = open(null);
  pointer('onPointerDown', 0);
  pointer('onPointerMove', 120);
  rest(3000);
  expect(write).not.toHaveBeenCalled();

  pointer('onPointerUp', 120);
  rest();

  expect(write).toHaveBeenCalledTimes(1);
});

it('saves only the page while the whole of it is shown, and nothing for the first one', () => {
  const { hook, wheel, write } = open(null);
  hook.rerender({ pageId: 'p2' });
  rest();
  expect(write).toHaveBeenLastCalledWith({ page: 'p2' });

  wheel({ deltaX: 10, deltaY: 0 });
  rest();
  expect(write).toHaveBeenLastCalledWith({ page: 'p2', view: expect.any(String) });

  hook.rerender({ pageId: 'p1' });
  rest();
  expect(write).toHaveBeenLastCalledWith(null);
});

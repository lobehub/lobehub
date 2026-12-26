import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it } from 'vitest';

import { usePagePlaceStorage } from './usePagePlaceStorage.desktop';

const openAt = (url: string) =>
  renderHook(() => ({ location: useLocation(), storage: usePagePlaceStorage('art_1') }), {
    wrapper: ({ children }: { children: ReactNode }) =>
      createElement(MemoryRouter, { children, initialEntries: [url] }),
  });

afterEach(() => sessionStorage.clear());

it('keeps the place across a reload without touching the address of the tab', () => {
  const place = { page: 'p2', view: '12.5_-340_1.39' };
  const first = openAt('/artboards/art_1');
  const { key } = first.result.current.location;
  act(() => first.result.current.storage.write(place));
  expect(first.result.current.location.key).toBe(key);
  first.unmount();

  const { storage } = openAt('/artboards/art_1').result.current;
  expect(storage.read()).toEqual(place);

  storage.write(null);
  expect(storage.read()).toBeNull();
});

it('drops the board a link opened at once the view has moved on, so a reload keeps the view', () => {
  const { result } = openAt('/artboards/art_1?board=b1&x=1');
  const { storage } = result.current;

  act(() => storage.write({ page: 'p1', view: '1_2_0.5' }));

  expect(result.current.location.search).toBe('?x=1');
  expect(result.current.storage).toBe(storage);
});

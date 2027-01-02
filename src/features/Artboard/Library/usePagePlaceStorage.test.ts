import { renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { usePagePlaceStorage } from './usePagePlaceStorage';

const openAt = (url: string) => {
  window.history.replaceState({ idx: 3, key: 'k' }, '', url);
  return renderHook(() => usePagePlaceStorage('art_1')).result.current;
};
const address = () => window.location.pathname + window.location.search + window.location.hash;

afterEach(() => window.history.replaceState(null, '', '/'));

it('keeps the place in the address without adding to the history or losing its state', () => {
  const storage = openAt('/team/artboards/art_1?utm=x#top');
  const { length } = window.history;
  const place = { page: 'p2', view: '12.5_-340_1.39' };

  storage.write(place);

  expect(address()).toBe('/team/artboards/art_1?utm=x&page=p2&view=12.5_-340_1.39#top');
  expect(storage.read()).toEqual(place);
  expect(window.history.length).toBe(length);
  expect(window.history.state).toEqual({ idx: 3, key: 'k' });

  storage.write(null);
  expect(address()).toBe('/team/artboards/art_1?utm=x#top');
});

it('drops the board a link opened at once the view has moved on', () => {
  const storage = openAt('/artboards/art_1?board=b1');

  storage.write({ page: 'p1', view: '1_2_0.5' });

  expect(address()).toBe('/artboards/art_1?page=p1&view=1_2_0.5');
});

it('leaves the address alone once it belongs to another page', () => {
  const storage = openAt('/artboards/art_1');
  window.history.pushState(null, '', '/resource/artboards');

  storage.write({ page: 'p1', view: '1_2_0.5' });

  expect(address()).toBe('/resource/artboards');
});

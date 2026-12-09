import { describe, expect, it } from 'vitest';

import { FilesTabs } from '@/types/files';

import { isOpeningItem } from './openingItem';

const file = { id: 'file_1', kind: 'file' } as const;

describe('isOpeningItem', () => {
  it('holds the skeleton while a claimed file URL waits for its viewer', () => {
    expect(
      isOpeningItem(file, { currentViewItemId: 'file_1', isItemMissing: false, mode: 'explorer' }),
    ).toBe(true);
  });

  it('falls back to the home when the item turns out missing', () => {
    expect(
      isOpeningItem(file, { currentViewItemId: 'file_1', isItemMissing: true, mode: 'explorer' }),
    ).toBe(false);
  });

  it('stops holding once a viewer opened', () => {
    expect(
      isOpeningItem(file, { currentViewItemId: 'file_1', isItemMissing: false, mode: 'editor' }),
    ).toBe(false);
  });

  it('renders the home at once after going back cleared the id', () => {
    expect(isOpeningItem(file, { isItemMissing: false, mode: 'explorer' })).toBe(false);
  });

  it('never holds on the home or the drive', () => {
    const state = { currentViewItemId: 'file_1', isItemMissing: false, mode: 'explorer' };
    expect(isOpeningItem({ kind: 'home' }, state)).toBe(false);
    expect(isOpeningItem({ category: FilesTabs.All, kind: 'drive' }, state)).toBe(false);
  });
});

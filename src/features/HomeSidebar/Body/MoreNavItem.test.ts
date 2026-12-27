import { renderHook } from '@testing-library/react';
import { ImageIcon } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

import { isNavItemActive, useMoreMenuItems } from './MoreNavItem';

const mocks = vi.hoisted(() => ({ openCustomizeSidebarModal: vi.fn() }));

vi.mock('./CustomizeSidebarModal', () => ({
  openCustomizeSidebarModal: mocks.openCustomizeSidebarModal,
}));

const generation = { icon: ImageIcon, key: 'image', title: 'Generation', url: '/image' };

const keysOf = (items: ReturnType<typeof useMoreMenuItems>) =>
  items.map((item) => {
    if (!item || typeof item !== 'object') return undefined;
    if ('key' in item && item.key !== undefined) return item.key;
    return 'type' in item ? item.type : undefined;
  });

describe('useMoreMenuItems', () => {
  it('lists the hidden links, then the sidebar customizer', () => {
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useMoreMenuItems([generation], onNavigate));

    expect(keysOf(result.current)).toEqual(['image', 'divider', 'customizeSidebar']);

    (result.current[0] as { onClick: () => void }).onClick();
    expect(onNavigate).toHaveBeenCalledWith('/image');

    (result.current[2] as { onClick: () => void }).onClick();
    expect(mocks.openCustomizeSidebarModal).toHaveBeenCalled();
  });

  it('offers only the customizer when nothing is hidden', () => {
    const { result } = renderHook(() => useMoreMenuItems([], vi.fn()));

    expect(keysOf(result.current)).toEqual(['customizeSidebar']);
  });
});

describe('isNavItemActive', () => {
  it('matches the page a hidden link opens, so More can mark it', () => {
    expect(isNavItemActive(generation, 'image')).toBe(true);
    expect(isNavItemActive(generation, 'home')).toBe(false);
    expect(
      isNavItemActive({ ...generation, activeTab: 'projects', key: 'project' }, 'projects'),
    ).toBe(true);
    expect(isNavItemActive({ ...generation, additionalActiveTabs: ['video'] }, 'video')).toBe(true);
  });
});

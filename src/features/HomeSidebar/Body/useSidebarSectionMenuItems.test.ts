import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHANNELS_HIDDEN_BY_DEFAULT,
  GENERATION_IN_MORE_BY_DEFAULT,
  MEMORY_IN_MORE_BY_DEFAULT,
  SKILLS_IN_SIDEBAR_BY_DEFAULT,
} from '@/store/global/selectors/systemStatus';

import { useSidebarSectionMenuItems } from './useSidebarSectionMenuItems';

const mocks = vi.hoisted(() => ({
  channelsEnabled: true,
  favorites: [{ id: 'f1' }] as unknown[] | undefined,
  favoritesError: undefined as Error | undefined,
  links: ['tasks', 'image'],
  recents: [{ id: 'r1' }] as unknown[] | undefined,
  openCustomizeSidebarModal: vi.fn(),
  status: {} as { hiddenSidebarSections?: string[]; sidebarItems?: string[] },
  updateSystemStatus: vi.fn(),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (s: unknown) => unknown) =>
    selector({ status: mocks.status, updateSystemStatus: mocks.updateSystemStatus }),
}));
vi.mock('@/hooks/useChannelsEnabled', () => ({
  useChannelsEnabled: () => mocks.channelsEnabled,
}));
vi.mock('@/features/Favorites', () => ({
  useFetchFavorites: () => ({ error: mocks.favoritesError }),
}));
vi.mock('@/hooks/useNavLayout', () => ({
  useNavLayout: () => ({
    bottomMenuItems: [],
    topNavItems: mocks.links.map((key) => ({ key })),
  }),
}));
vi.mock('@/store/user', () => ({
  useUserStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/user/slices/auth/selectors', () => ({
  authSelectors: { isLogin: () => true },
}));
vi.mock('@/store/home', () => ({
  useHomeStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/store/home/selectors', () => ({
  favoriteSelectors: { favoriteList: () => mocks.favorites },
  homeRecentSelectors: { query: () => () => mocks.recents },
}));
vi.mock('./CustomizeSidebarModal', () => ({
  openCustomizeSidebarModal: mocks.openCustomizeSidebarModal,
}));

type MenuItem = { disabled?: boolean; key?: string; onClick?: () => void; type?: string };

const itemsFor = (key: string) =>
  renderHook(() => useSidebarSectionMenuItems(key)).result.current as MenuItem[];
const find = (items: MenuItem[], key: string) => items.find((item) => item.key === key)!;

describe('useSidebarSectionMenuItems', () => {
  beforeEach(() => {
    mocks.channelsEnabled = true;
    mocks.favorites = [{ id: 'f1' }];
    mocks.favoritesError = undefined;
    mocks.links = ['tasks', 'image'];
    mocks.recents = [{ id: 'r1' }];
    mocks.openCustomizeSidebarModal.mockReset();
    mocks.updateSystemStatus.mockReset();
    // Channels and Generation shown: the user turned them back on after the defaults moved them.
    // Saved by hand after Recents moved to the bottom (the marker), so it is kept as is.
    mocks.status = {
      hiddenSidebarSections: [CHANNELS_HIDDEN_BY_DEFAULT, GENERATION_IN_MORE_BY_DEFAULT],
      sidebarItems: [
        'tasks',
        'favorites',
        'recents',
        'agent',
        'channels',
        '__spacer__',
        'image',
        '__recents_last__',
      ],
    };
  });

  it('offers move, hide and customize sidebar', () => {
    expect(itemsFor('channels').map((item) => item.key ?? item.type)).toEqual([
      'moveUp',
      'moveDown',
      'hideSection',
      'divider',
      'customizeSidebar',
    ]);
  });

  it('moves the section within the accordion block', () => {
    const moveUp = find(itemsFor('channels'), 'moveUp');
    act(() => moveUp.onClick!());

    const { sidebarItems } = mocks.updateSystemStatus.mock.calls[0][0] as {
      sidebarItems: string[];
    };
    const spacerIndex = sidebarItems.indexOf('__spacer__');
    // Projects (here off, so rendering nothing) sit in the block above Agents.
    expect(sidebarItems.slice(spacerIndex - 5, spacerIndex)).toEqual([
      'favorites',
      'recents',
      'project',
      'channels',
      'agent',
    ]);
  });

  it('hides the section', () => {
    mocks.status.hiddenSidebarSections = [
      'recents',
      CHANNELS_HIDDEN_BY_DEFAULT,
      GENERATION_IN_MORE_BY_DEFAULT,
      SKILLS_IN_SIDEBAR_BY_DEFAULT,
      MEMORY_IN_MORE_BY_DEFAULT,
    ];

    const hide = find(itemsFor('favorites'), 'hideSection');
    act(() => hide.onClick!());

    expect(mocks.updateSystemStatus).toHaveBeenCalledWith({
      hiddenSidebarSections: [
        'recents',
        CHANNELS_HIDDEN_BY_DEFAULT,
        GENERATION_IN_MORE_BY_DEFAULT,
        SKILLS_IN_SIDEBAR_BY_DEFAULT,
        MEMORY_IN_MORE_BY_DEFAULT,
        'favorites',
      ],
    });
  });

  it('opens the customize sidebar modal', () => {
    const customize = find(itemsFor('favorites'), 'customizeSidebar');
    act(() => customize.onClick!());

    expect(mocks.openCustomizeSidebarModal).toHaveBeenCalled();
  });

  it('disables moving past the ends of the visible sections', () => {
    expect(find(itemsFor('tasks'), 'moveUp').disabled).toBe(true);
    expect(find(itemsFor('tasks'), 'moveDown').disabled).toBe(false);

    mocks.status.sidebarItems = [
      'tasks',
      'favorites',
      'recents',
      'agent',
      'channels',
      '__spacer__',
      '__recents_last__',
    ];
    expect(find(itemsFor('channels'), 'moveDown').disabled).toBe(true);
    expect(find(itemsFor('agent'), 'moveDown').disabled).toBe(false);

    mocks.channelsEnabled = false;
    expect(find(itemsFor('agent'), 'moveDown').disabled).toBe(true);
  });

  it('moves the section block below a link saved under it', () => {
    const moveDown = find(itemsFor('channels'), 'moveDown');
    expect(moveDown.disabled).toBe(false);
    act(() => moveDown.onClick!());

    const { sidebarItems } = mocks.updateSystemStatus.mock.calls[0][0] as {
      sidebarItems: string[];
    };
    const imageIndex = sidebarItems.indexOf('image');
    expect(sidebarItems.slice(imageIndex, imageIndex + 6)).toEqual([
      'image',
      'favorites',
      'recents',
      'project',
      'agent',
      'channels',
    ]);
  });

  it('steps over hidden sections and Channels while they are off', () => {
    mocks.channelsEnabled = false;
    mocks.status = {
      hiddenSidebarSections: ['recents'],
      sidebarItems: ['tasks', 'agent', 'recents', 'channels', 'favorites', '__spacer__', 'image'],
    };

    const moveUp = find(itemsFor('favorites'), 'moveUp');
    act(() => moveUp.onClick!());

    const { sidebarItems } = mocks.updateSystemStatus.mock.calls[0][0] as {
      sidebarItems: string[];
    };
    expect(sidebarItems.indexOf('favorites')).toBeLessThan(sidebarItems.indexOf('agent'));
  });

  it('steps over sections that render nothing', () => {
    // Recents are known empty and Favorites have nothing starred.
    mocks.recents = [];
    mocks.favorites = [];
    mocks.status.sidebarItems = [
      'tasks',
      'recents',
      'channels',
      'favorites',
      'agent',
      '__spacer__',
      'image',
    ];

    const moveUp = find(itemsFor('channels'), 'moveUp');
    act(() => moveUp.onClick!());

    const { sidebarItems } = mocks.updateSystemStatus.mock.calls[0][0] as {
      sidebarItems: string[];
    };
    // Channels pass Tasks, the nearest section that renders, and the sections
    // stay one block led by Channels.
    const block = ['channels', 'recents', 'favorites', 'project', 'agent'];
    const start = sidebarItems.indexOf('channels');
    expect(start).toBeLessThan(sidebarItems.indexOf('tasks'));
    expect(sidebarItems.slice(start, start + block.length)).toEqual(block);
  });

  it('keeps Recents a move target while they are still loading', () => {
    mocks.recents = undefined;
    mocks.status.sidebarItems = ['recents', 'channels', 'agent', '__spacer__'];

    expect(find(itemsFor('channels'), 'moveUp').disabled).toBe(false);
  });

  it('counts Favorites that failed to load, since they show a retry', () => {
    mocks.favorites = undefined;
    mocks.favoritesError = new Error('offline');
    mocks.status.sidebarItems = ['favorites', 'recents', 'agent', '__spacer__'];

    expect(find(itemsFor('favorites'), 'moveDown').disabled).toBe(false);
    expect(find(itemsFor('recents'), 'moveUp').disabled).toBe(false);
  });
});

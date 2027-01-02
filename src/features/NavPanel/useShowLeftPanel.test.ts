import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalStore } from '@/store/global';

import { useIsLeftPanelDocked, useIsNavPanelOverlay, useShowLeftPanel } from './useShowLeftPanel';

let pathname = '/';

vi.mock('react-router', () => ({
  useLocation: () => ({ pathname, search: '' }),
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => 'lobe-team',
}));

const setShowLeftPanel = (showLeftPanel: boolean, navPanelOverride?: boolean) =>
  useGlobalStore.setState((s) => ({
    navPanelFoldOwners: [],
    navPanelOverride,
    status: { ...s.status, showLeftPanel },
  }));

describe('useShowLeftPanel', () => {
  beforeEach(() => {
    pathname = '/';
    setShowLeftPanel(true);
  });

  it('follows the saved preference on ordinary routes', () => {
    pathname = '/lobe-team/resource';
    const { result, rerender } = renderHook(() => useShowLeftPanel());
    expect(result.current).toBe(true);

    setShowLeftPanel(false);
    rerender();
    expect(result.current).toBe(false);
  });

  it.each(['/lobe-team/artboards/art-1', '/lobe-team/resource/file/file_1'])(
    'hides the panel on %s without changing the preference',
    (path) => {
      pathname = path;
      const { result } = renderHook(() => useShowLeftPanel());

      expect(result.current).toBe(false);
      expect(useGlobalStore.getState().status.showLeftPanel).toBe(true);
    },
  );

  it('treats a manually reopened portal-folded panel as an overlay rather than docked', () => {
    pathname = '/lobe-team/topic/tpc_1';
    setShowLeftPanel(true, true);

    const { result } = renderHook(() => ({
      docked: useIsLeftPanelDocked(),
      overlay: useIsNavPanelOverlay(),
      shown: useShowLeftPanel(),
    }));

    expect(result.current).toEqual({ docked: false, overlay: true, shown: true });
  });
});

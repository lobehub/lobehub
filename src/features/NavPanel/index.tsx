'use client';

import * as stylex from '@stylexjs/stylex';
import { memo, useSyncExternalStore } from 'react';

import { useGlobalStore } from '@/store/global';

import { NavPanelDraggable } from './components/NavPanelDraggable';
import {
  DEFAULT_NAV_SKELETON_SHAPE,
  NAV_SKELETON_SHAPES,
  NavSideBarSkeleton,
} from './components/SideBarSkeleton';
import { NAV_PANEL_RIGHT_DRAWER_ID } from './constants';
import { getNavPanelRegistrySnapshot, subscribeNavPanelRegistry } from './registry';
import { FULLSCREEN_NAV_KEY } from './routeKey';
import { useActiveNavKey } from './useActiveNavKey';
import { useIsNavPanelOverlay } from './useShowLeftPanel';

const styles = stylex.create({
  overlayBackdrop: {
    position: 'absolute',
    zIndex: 199,
    inset: 0,
  },
});

const NavPanelFallback = memo<{ navKey: string }>(({ navKey }) => (
  <NavSideBarSkeleton {...(NAV_SKELETON_SHAPES[navKey] ?? DEFAULT_NAV_SKELETON_SHAPE)} />
));

const NavPanel = memo(() => {
  const routeNavKey = useActiveNavKey();
  const isOverlay = useIsNavPanelOverlay();
  const toggleLeftPanel = useGlobalStore((s) => s.toggleLeftPanel);
  // A full screen route collapses the panel; it keeps the Home content so the
  // panel has nothing to load and reopens as it was when the route is left.
  const activeNavKey = routeNavKey === FULLSCREEN_NAV_KEY ? 'home' : routeNavKey;
  const getActiveContent = () => getNavPanelRegistrySnapshot().get(activeNavKey);
  const registeredContent = useSyncExternalStore(
    subscribeNavPanelRegistry,
    getActiveContent,
    getActiveContent,
  );
  const activeContent = registeredContent
    ? { key: activeNavKey, node: registeredContent.node }
    : { key: `pending:${activeNavKey}`, node: <NavPanelFallback navKey={activeNavKey} /> };
  const getHomeContent = () => getNavPanelRegistrySnapshot().get('home')?.node;
  const homeContent = useSyncExternalStore(
    subscribeNavPanelRegistry,
    getHomeContent,
    getHomeContent,
  );

  return (
    <>
      {isOverlay && (
        <div
          aria-hidden
          className={stylex.props(styles.overlayBackdrop).className}
          data-testid="nav-panel-overlay-backdrop"
          onClick={() => toggleLeftPanel(false)}
        />
      )}
      <NavPanelDraggable activeContent={activeContent} homeContent={homeContent} />
      <div
        id={NAV_PANEL_RIGHT_DRAWER_ID}
        style={{
          height: '100%',
          position: 'relative',
          width: 0,
          zIndex: 10,
        }}
      />
    </>
  );
});

NavPanel.displayName = 'NavPanel';

export { NavPanelPortal } from './NavPanelPortal';
export { useActiveNavKey } from './useActiveNavKey';
export default NavPanel;

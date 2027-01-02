'use client';

import { ActionIcon, DrawerPopup, DrawerPortal, DrawerRoot, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { memo, Suspense, useEffect, useState } from 'react';

import { useHeaderActionSize } from '@/styles/density';

import SkeletonList from './components/SkeletonList';
import { NAV_PANEL_RIGHT_DRAWER_ID } from './constants';
import { useNavItemMetrics } from './density';
import { OverlayContainerContext } from './OverlayContainer';
import SideBarHeaderLayout from './SideBarHeaderLayout';

const DRAWER_WIDTH = 280;

// Stays under the base-ui floating tier (1100) so dropdowns and popovers raised
// from inside the panel still paint above it.
const DRAWER_Z_INDEX = 1000;

const styles = stylex.create({
  body: {
    overflowX: 'hidden',
    overflowY: 'auto',
    flex: '1',
    minHeight: '0',
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  panel: {
    borderInlineWidth: '1px',
    borderInlineStyle: 'solid',
    borderInlineColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
    boxShadow: '4px 0 8px -2px rgb(0 0 0 / 4%)',
  },
  popup: { position: 'absolute', overflow: 'hidden' },
});

interface SideBarDrawerProps {
  action?: ReactNode;
  children?: ReactNode;
  onClose: () => void;
  open: boolean;
  subHeader?: ReactNode;
  title?: ReactNode;
  /** Content that needs more room (e.g. rows with inline actions) can widen past the default. */
  width?: number;
}

const SideBarDrawer = memo<SideBarDrawerProps>(
  ({ subHeader, open, onClose, children, title, action, width = DRAWER_WIDTH }) => {
    const headerActionSize = useHeaderActionSize(true);
    const { headerLabelFontSize, headerLabelWeight } = useNavItemMetrics();
    const [overlayContainer, setOverlayContainer] = useState<HTMLDivElement | null>(null);
    const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);

    useEffect(() => {
      setPortalContainer(document.querySelector<HTMLElement>(`#${NAV_PANEL_RIGHT_DRAWER_ID}`));
    }, []);

    return (
      <OverlayContainerContext value={overlayContainer}>
        <DrawerRoot
          modal={false}
          open={open}
          zIndex={DRAWER_Z_INDEX}
          onOpenChange={(nextOpen, eventDetails) => {
            if (nextOpen || eventDetails.reason === 'outside-press') return;
            onClose();
          }}
        >
          <DrawerPortal container={portalContainer}>
            <DrawerPopup
              flush
              className={stylex.props(styles.popup).className}
              panelClassName={stylex.props(styles.panel).className}
              placement={'left'}
              ref={setOverlayContainer}
              width={width}
            >
              <SideBarHeaderLayout
                showBack={false}
                showTogglePanelButton={false}
                left={
                  typeof title === 'string' ? (
                    <Text
                      ellipsis
                      fontSize={headerLabelFontSize}
                      style={{ paddingLeft: 8 }}
                      weight={headerLabelWeight}
                    >
                      {title}
                    </Text>
                  ) : (
                    title
                  )
                }
                right={
                  <>
                    {action}
                    <ActionIcon
                      icon={XIcon}
                      size={headerActionSize}
                      style={{ marginInlineEnd: -2 }}
                      onClick={onClose}
                    />
                  </>
                }
              />
              {subHeader}
              <div {...stylex.props(styles.body)}>
                <Suspense
                  fallback={
                    <Flexbox gap={1} paddingBlock={1} paddingInline={4}>
                      <SkeletonList rows={3} />
                    </Flexbox>
                  }
                >
                  {children}
                </Suspense>
              </div>
            </DrawerPopup>
          </DrawerPortal>
        </DrawerRoot>
      </OverlayContainerContext>
    );
  },
);

export default SideBarDrawer;

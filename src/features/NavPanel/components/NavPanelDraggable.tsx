'use client';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the toggle, user chevron and back button are rendered by descendant features and reached only by id
import { createStaticStyles, cssVar, DraggablePanel } from '@lobehub/ui';
import { cssVar as stylexCssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type ReactNode } from 'react';
import { Activity, memo, Suspense, useMemo, useRef } from 'react';

import NavPanelUpgradeEntry from '@/business/client/features/NavPanelUpgradeEntry';
import { isDesktop } from '@/const/version';
import { MAC_VIBRANCY_BACKGROUND } from '@/features/Electron/system/macWindowFullscreen';
import Footer from '@/features/HomeSidebar/Footer';
import { USER_DROPDOWN_ICON_ID } from '@/features/NavPanel/constants';
import { TOGGLE_BUTTON_ID } from '@/features/NavPanel/ToggleLeftPanelButton';
import { useGlobalStore } from '@/store/global';
import {
  NAV_PANEL_COLLAPSE_THRESHOLD,
  NAV_PANEL_MAX_WIDTH,
  NAV_PANEL_MIN_WIDTH,
  systemStatusSelectors,
} from '@/store/global/selectors';
import { useInterfaceDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';
import { sx } from '@/styles/sx';
import { isMacOS } from '@/utils/platform';

import { NavPanelDensityContext } from '../density';
import { useNavPanelSizeChangeHandler } from '../hooks/useNavPanel';
import { useIsNavPanelOverlay, useShowLeftPanel } from '../useShowLeftPanel';
import { BACK_BUTTON_ID } from './BackButton';

const styles = stylex.create({
  content: {
    position: 'relative',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: '100%',
    maxHeight: '100%',
  },
  inner: {
    position: 'relative',
    overflow: 'hidden',
    flex: '1',
    minWidth: '240px',
    maxWidth: '100%',
    minHeight: 0,
  },
  layer: {
    position: 'absolute',
    inset: 0,
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    minWidth: '240px',
    maxWidth: '100%',
    minHeight: '100%',
    maxHeight: '100%',
  },
  panel: {
    userSelect: 'none',
    height: '100%',
    color: stylexCssVar.colorTextSecondary,
  },
  panelBackground: {
    backgroundColor: stylexCssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  // MAC_VIBRANCY_BACKGROUND, written out because StyleX cannot read imports.
  panelBackgroundVibrancy: {
    backgroundColor: 'var(--mac-panel-bg, transparent)',
    backgroundImage: 'none',
  },
});

// The header toggle, the user dropdown chevron and the back button are rendered
// by descendant features and found by id; the panel's hover reaches them only
// through these selectors.
const fallback = createStaticStyles(({ css, cssVar }) => ({
  panel: css`
    * {
      user-select: none;
    }

    #${TOGGLE_BUTTON_ID} {
      width: 0 !important;
      opacity: 0;
      transition:
        opacity,
        width 0.2s ${cssVar.motionEaseOut};
    }

    #${USER_DROPDOWN_ICON_ID} {
      width: 0 !important;
      opacity: 0;
      transition:
        opacity,
        width 0.2s ${cssVar.motionEaseOut};
    }
    #${BACK_BUTTON_ID} {
      width: ${densityVars.iconBox} !important;
    }

    &:hover {
      #${TOGGLE_BUTTON_ID} {
        width: ${densityVars.iconBox} !important;
        opacity: 1;
      }

      #${USER_DROPDOWN_ICON_ID} {
        width: 14px !important;
        opacity: 1;
      }
    }
  `,
}));

const isVibrancyPanel = isDesktop && isMacOS();

interface NavPanelDraggableProps {
  activeContent: {
    key: string;
    node: ReactNode;
  };
  homeContent?: ReactNode;
}

const classNames = {
  content: stylex.props(styles.content).className,
};

const hiddenLayerStyle = { display: 'none' };

export const NavPanelDraggable = memo<NavPanelDraggableProps>(({ activeContent, homeContent }) => {
  const [togglePanel, isStatusInit, isFloating] = useGlobalStore((s) => [
    s.toggleLeftPanel,
    systemStatusSelectors.isStatusInit(s),
    systemStatusSelectors.isNavPanelFloating(s),
  ]);
  const expand = useShowLeftPanel();
  const isOverlay = useIsNavPanelOverlay();
  const handleSizeChange = useNavPanelSizeChangeHandler();
  const interfaceDensity = useInterfaceDensity();

  // Defer DraggablePanel mount until system status hydrates; otherwise defaultSize
  // captures the pre-hydration default and the DOM drifts off NavigationBar's live width.
  const defaultWidthRef = useRef(0);
  if (defaultWidthRef.current === 0 && isStatusInit) {
    defaultWidthRef.current = systemStatusSelectors.leftPanelWidth(useGlobalStore.getState());
  }

  const panelStyle = useMemo(
    () => ({
      background: isVibrancyPanel && !isFloating ? MAC_VIBRANCY_BACKGROUND : cssVar.colorBgLayout,
      ...(isOverlay ? { boxShadow: cssVar.boxShadowSecondary } : isFloating ? {} : { zIndex: 11 }),
    }),
    [isFloating, isOverlay],
  );

  if (defaultWidthRef.current === 0) {
    const pendingWidth = systemStatusSelectors.leftPanelWidth(useGlobalStore.getState());
    return <div aria-hidden style={{ flexShrink: 0, height: '100%', width: pendingWidth }} />;
  }

  const defaultSize = { height: '100%', width: defaultWidthRef.current };
  const isHomeActive = activeContent.key === 'home';

  return (
    <DraggablePanel
      classNames={classNames}
      collapseThreshold={NAV_PANEL_COLLAPSE_THRESHOLD}
      defaultSize={defaultSize}
      expand={expand}
      expandable={false}
      maxWidth={NAV_PANEL_MAX_WIDTH}
      minWidth={NAV_PANEL_MIN_WIDTH}
      mode={isFloating ? 'float' : 'fixed'}
      placement="left"
      showBorder={isOverlay}
      style={panelStyle}
      className={
        sx(
          styles.panel,
          isVibrancyPanel && !isFloating ? styles.panelBackgroundVibrancy : styles.panelBackground,
          fallback.panel,
        ).className
      }
      onExpandChange={togglePanel}
      onSizeDragging={handleSizeChange}
    >
      <NavPanelDensityContext value={interfaceDensity}>
        <div {...stylex.props(styles.inner)}>
          {/* Home stays mounted while a route-owned panel is active so its list
            state survives the round trip. Activity keeps the fibers but not the
            visibility, so the layer is force-hidden like HomeLayout does. */}
          {homeContent && (
            <Activity mode={isHomeActive ? 'visible' : 'hidden'} name="NavPanelHome">
              <div
                className={stylex.props(styles.layer).className}
                style={isHomeActive ? undefined : hiddenLayerStyle}
              >
                {homeContent}
              </div>
            </Activity>
          )}
          {!isHomeActive && (
            <div {...stylex.props(styles.layer)} key={activeContent.key}>
              {activeContent.node}
            </div>
          )}
        </div>
        <Suspense fallback={null}>
          <NavPanelUpgradeEntry />
        </Suspense>
        <Suspense>
          <Footer />
        </Suspense>
      </NavPanelDensityContext>
    </DraggablePanel>
  );
});

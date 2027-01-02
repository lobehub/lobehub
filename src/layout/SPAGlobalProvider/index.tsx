'use client';

import { ContextMenuHost, ModalHost, ToastHost, TooltipGroup } from '@lobehub/ui';
import { domMax, LazyMotion } from 'motion/react';
import {
  Component,
  type CSSProperties,
  lazy,
  memo,
  type PropsWithChildren,
  Suspense,
  useState,
} from 'react';
import { useInRouterContext, useLocation } from 'react-router';

import { LobeAnalyticsProviderWrapper } from '@/components/Analytics/LobeAnalyticsProviderWrapper';
import { DragUploadProvider } from '@/components/DragUploadZone/DragUploadProvider';
import { isDesktop } from '@/const/version';
import { useDevDockMounted } from '@/hooks/useDevDockMounted';
import AuthProvider from '@/layout/AuthProvider';
import { MarketAuthProvider } from '@/layout/AuthProvider/MarketAuth';
import AppTheme from '@/layout/GlobalProvider/AppTheme';
import { FaviconProvider } from '@/layout/GlobalProvider/FaviconProvider';
import { GroupWizardProvider } from '@/layout/GlobalProvider/GroupWizardProvider';
import QueryProvider from '@/layout/GlobalProvider/Query';
import ServerVersionOutdatedAlert from '@/layout/GlobalProvider/ServerVersionOutdatedAlert';
import StoreInitialization, {
  BuiltinAgentInitialization,
} from '@/layout/GlobalProvider/StoreInitialization';
import { registerNativeContextMenuInterceptor } from '@/libs/contextMenu';
import PrePaintSignal from '@/libs/replica/PrePaintSignal';
import { usePostRenderReady } from '@/spa/atoms/app';
import { isOnboardingPathname } from '@/spa/initialize/routeLocation';
import { readCachedRuntimeConfig } from '@/store/serverConfig/desktopCache';
import { ServerConfigStoreProvider } from '@/store/serverConfig/Provider';
import { useUserStore } from '@/store/user';
import type { SPAServerConfig } from '@/types/spaServerConfig';

import Locale from './Locale';

registerNativeContextMenuInterceptor();

// Read before the first render: the server already verified this session, so
// the user-state request starts on mount instead of after the session check.
const spaBootstrap = typeof window === 'undefined' ? undefined : window.__SPA_BOOTSTRAP__;
if (spaBootstrap) useUserStore.getState().adoptBootstrapIdentity(spaBootstrap.userState.userId);

const DevDock = lazy(() => import('@/features/DevDock'));
const ImperativeMountHost = lazy(() => import('@/components/ImperativeMount'));
const DynamicFavicon = lazy(() => import('@/layout/GlobalProvider/DynamicFavicon'));
const BackgroundActivityMonitor = lazy(() => import('@/features/BackgroundActivity/Monitor'));
const TaskDock = lazy(() => import('@/features/TaskDock'));

const devDockLayoutStyle: CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  flex: 1,
  flexDirection: 'column',
  minHeight: 0,
  width: '100%',
};

class DevDockBoundary extends Component<PropsWithChildren, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export const DevDockLayout = memo<PropsWithChildren>(({ children }) => {
  const mounted = useDevDockMounted() && !window.location.pathname.startsWith('/popup');

  return (
    <>
      <div style={devDockLayoutStyle}>{children}</div>
      {mounted && (
        <DevDockBoundary>
          <Suspense>
            <DevDock />
          </Suspense>
        </DevDockBoundary>
      )}
    </>
  );
});

DevDockLayout.displayName = 'DevDockLayout';

const renderTaskOverlays = (pathname: string) => {
  if (isOnboardingPathname(pathname)) return null;

  return (
    <>
      <TaskDock />
      {isDesktop && !pathname.startsWith('/popup') && <BackgroundActivityMonitor />}
    </>
  );
};

const RouterTaskOverlays = memo(() => {
  const { pathname } = useLocation();
  return renderTaskOverlays(pathname);
});

RouterTaskOverlays.displayName = 'RouterTaskOverlays';

// Only omit TaskDock / BackgroundActivityMonitor during `/onboarding` so normal
// working routes keep task progress and cancel controls available even if
// postRender warmup lags or fails.
const TaskOverlays = memo(() => {
  const inRouter = useInRouterContext();
  if (inRouter) return <RouterTaskOverlays />;

  const pathname = typeof window === 'undefined' ? '/' : window.location.pathname;
  return renderTaskOverlays(pathname);
});

TaskOverlays.displayName = 'TaskOverlays';

const SPAGlobalProvider = memo<PropsWithChildren>(({ children }) => {
  const postRenderReady = usePostRenderReady();
  const serverConfig: SPAServerConfig | undefined = window.__SERVER_CONFIG__;
  // The web renders the config into the page; desktop restores the one its last
  // launch fetched for this user (identity comes from preload before render).
  const [runtimeConfig] = useState(
    () =>
      spaBootstrap?.globalConfig ??
      (isDesktop ? readCachedRuntimeConfig(useUserStore.getState().user?.id) : undefined),
  );

  const locale = document.documentElement.lang || 'en-US';
  const isMobile =
    (serverConfig?.isMobile ?? typeof __MOBILE__ !== 'undefined') ? __MOBILE__ : false;

  const content = (
    <AuthProvider>
      <MarketAuthProvider isDesktop={isDesktop}>
        <StoreInitialization />

        {isDesktop && <ServerVersionOutdatedAlert />}
        <FaviconProvider>
          {postRenderReady && (
            <Suspense>
              <DynamicFavicon />
            </Suspense>
          )}
          <GroupWizardProvider>
            <DragUploadProvider>
              <LazyMotion features={domMax}>
                <TooltipGroup layoutAnimation={false}>
                  <LobeAnalyticsProviderWrapper>
                    <PrePaintSignal>
                      <BuiltinAgentInitialization />
                      <DevDockLayout>{children}</DevDockLayout>
                    </PrePaintSignal>
                  </LobeAnalyticsProviderWrapper>
                </TooltipGroup>
                <ModalHost />
                <ToastHost />
                <ContextMenuHost />
                <Suspense>
                  <TaskOverlays />
                  <ImperativeMountHost />
                </Suspense>
              </LazyMotion>
            </DragUploadProvider>
          </GroupWizardProvider>
        </FaviconProvider>
      </MarketAuthProvider>
    </AuthProvider>
  );

  return (
    <Locale defaultLang={locale}>
      <AppTheme>
        <ServerConfigStoreProvider
          featureFlags={serverConfig?.featureFlags}
          isMobile={isMobile}
          runtimeConfig={runtimeConfig}
          serverConfig={serverConfig?.config}
        >
          <QueryProvider>{content}</QueryProvider>
        </ServerConfigStoreProvider>
      </AppTheme>
    </Locale>
  );
});

SPAGlobalProvider.displayName = 'SPAGlobalProvider';

export default SPAGlobalProvider;

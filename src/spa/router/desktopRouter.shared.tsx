'use client';

import { Download, HomeIcon, Image, Music, Settings, Video } from 'lucide-react';
import { createElement, type ReactElement } from 'react';
import type { RouteObject } from 'react-router';

import {
  BusinessDesktopRoutesWithMainLayout,
  BusinessDesktopRoutesWithoutMainLayout,
} from '@/business/client/BusinessDesktopRoutes';
import AppsSkeleton from '@/components/Skeleton/Apps';
import AgentConversationLayoutSkeleton from '@/components/Skeleton/Conversation/AgentLayout';
import ConversationLayoutSkeleton from '@/components/Skeleton/Conversation/Layout';
import ConversationSegmentSkeleton from '@/components/Skeleton/Conversation/Segment';
import { delayed } from '@/components/Skeleton/Delayed';
import GenerationSkeleton from '@/components/Skeleton/Generation';
import ProviderSettingsSkeleton, {
  ProviderDetailSkeleton,
} from '@/components/Skeleton/Settings/Provider';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import { VAULT_TAB_SEARCH } from '@/features/EnvironmentsAndCreds/const';
import { pagePermissionRouteMeta, pageRouteMeta } from '@/features/Pages/routeMeta';
import ResourceCategorySkeleton from '@/features/ResourceHome/Skeleton';
import {
  createSettingsRouteMeta,
  providerDetailRouteMeta,
  settingsRouteMeta,
} from '@/features/Settings/features/routeMeta';
import { topicConversationRouteMeta } from '@/features/TopicConversation/routeMeta';
import { workspaceHomeRouteMeta } from '@/features/Workspace/routeMeta';
import WorkspaceProviderRedirect from '@/features/WorkspaceSetting/ProviderRedirect';
import { createWorkspaceSettingsRouteMeta } from '@/features/WorkspaceSetting/routeMeta';
import { agentChatDesktopRouteMeta } from '@/routes/(main)/agent/features/routeMeta';
import {
  groupPermissionRouteMeta,
  groupProfileRouteMeta,
  groupRouteMeta,
} from '@/routes/(main)/group/features/routeMeta';
import AppShellSkeleton, { APP_SHELL_FALLBACK_ID } from '@/spa/BootShell/AppShellSkeleton';
import { loadRouteWithBuiltinToolSurfaces } from '@/spa/initialize/toolSurfaces';
import { agentChatTopicListLoader } from '@/spa/router/agentChatTopicListLoader';
import { agentPageChildren } from '@/spa/router/agentPageRoutes';
import { evalRoute } from '@/spa/router/evalRoutes';
import { homeInboxLoader } from '@/spa/router/homeInboxLoader';
import {
  legacyCommunityRoutes,
  legacySettingsMarketplaceRedirects,
  marketplaceRoute,
} from '@/spa/router/marketplaceRoutes';
import { memoryChildren, settingsMemoryChildren } from '@/spa/router/memoryRoutes';
import { onboardingRoute } from '@/spa/router/onboardingRoute';
import { pageListLoader } from '@/spa/router/pageListLoader';
import { projectWorkspaceRoute } from '@/spa/router/projectWorkspaceRoutes';
import { agentAccessLoader, agentGroupAccessLoader } from '@/spa/router/resourceAccessLoader';
import { artboardRoute, resourceRoute, skillPageRoute } from '@/spa/router/resourceRoutes';
import { NoRouteSkeleton, routeMeta } from '@/spa/router/routeMeta';
import { LegacySandboxStorageRedirect } from '@/spa/router/sandboxStorageRedirect';
import { settingsTabLoader } from '@/spa/router/statsPageLoader';
import { taskWorkspaceChildren } from '@/spa/router/taskWorkspaceRoutes';
import { withSegmentFallback } from '@/spa/router/withSegmentFallback';
import { workspaceSettingsContentRoute } from '@/spa/router/workspaceSettingsRoutes';
import { SettingsTabs } from '@/store/global/initialState';
import { WorkspaceSettingsTabs } from '@/types/workspaceSettings';
import { dynamicElement, dynamicLayout, ErrorBoundary, redirectElement } from '@/utils/router';

import { collaborationRoutes } from './collaborationRoutes';
import { legacySettingsTabRedirects, legacyWorkspaceBillingRoute } from './legacySettingsRoutes';

export { ResourceCategorySkeleton };

const agentChatElement = dynamicElement(
  () => loadRouteWithBuiltinToolSurfaces(() => import('@/routes/(main)/agent')),
  'Desktop > Chat',
  { fallback: delayed(<ConversationSegmentSkeleton />), preloadId: 'agent' },
);

const groupChatElement = dynamicElement(
  () => loadRouteWithBuiltinToolSurfaces(() => import('@/routes/(main)/group')),
  'Desktop > Agent Group',
  { fallback: delayed(<ConversationLayoutSkeleton />), preloadId: 'group' },
);

export interface MainAreaRouteOptions {
  /** Electron renders Home inside each tab router; Web renders it beside the router outlet. */
  createHomeElement?: () => ReactElement;
  /** Electron keeps the workspace settings redirect behind its own lazy route module. */
  createWorkspaceSettingsIndexElement?: () => ReactElement;
}

const deferPlatformElement = (factory?: () => ReactElement) =>
  factory ? createElement(factory) : undefined;

/**
 * Children shared between the root tree (`/`) and the workspace tree
 * (`/:workspaceSlug`). Personal-only segments (settings, index, catch-all,
 * the workspace-slug block itself) are NOT included.
 *
 * Index redirects inside this list use **relative paths** so they resolve
 * correctly under both `/` (→ `/`) and `/:workspaceSlug` (→ `/:workspaceSlug`).
 */
export const sharedMainAreaChildren: RouteObject[] = [
  // Chat routes (agent)
  {
    children: [
      {
        element: redirectElement('..'),
        index: true,
      },
      {
        children: [
          {
            children: [
              {
                element: agentChatElement,
                handle: { meta: agentChatDesktopRouteMeta },
                index: true,
                loader: agentChatTopicListLoader,
              },
              {
                element: agentChatElement,
                handle: { meta: agentChatDesktopRouteMeta },
                loader: agentChatTopicListLoader,
                path: ':topicId',
              },
            ],
            element: dynamicLayout(
              () => import('@/routes/(main)/agent/(chat)/_layout'),
              'Desktop > Chat > ChatLayout',
              { fallback: delayed(<AgentConversationLayoutSkeleton />), preloadId: 'agent' },
            ),
          },
          ...agentPageChildren,
        ],
        element: dynamicLayout(
          () => import('@/routes/(main)/agent/_layout'),
          'Desktop > Chat > Layout',
          { preloadId: 'agent' },
        ),
        errorElement: <ErrorBoundary />,
        // Seed the persisted access record before the config gates decide.
        loader: agentAccessLoader,
        path: ':aid',
      },
    ],
    path: 'agent',
  },

  // Group chat routes
  {
    children: [
      {
        element: redirectElement('..'),
        index: true,
      },
      {
        children: [
          {
            element: groupChatElement,
            handle: { meta: groupRouteMeta },
            index: true,
          },
          {
            element: dynamicElement(
              () => import('@/routes/(main)/group/profile'),
              'Desktop > Agent Group > Profile',
            ),
            handle: { meta: groupProfileRouteMeta },
            path: 'profile',
          },
          {
            element: dynamicElement(
              () => import('@/routes/(main)/group/permission'),
              'Desktop > Agent Group > Permission',
            ),
            handle: { meta: groupPermissionRouteMeta },
            path: 'permission',
          },
          {
            element: groupChatElement,
            handle: { meta: groupRouteMeta },
            path: ':topicId',
          },
        ],
        element: dynamicLayout(
          () => import('@/routes/(main)/group/_layout'),
          'Desktop > Group > Layout',
          { preloadId: 'group' },
        ),
        errorElement: <ErrorBoundary />,
        loader: agentGroupAccessLoader,
        path: ':gid',
      },
    ],
    path: 'group',
  },

  // A topic opened from Home (e.g. Recent, or a Home send): the Home sidebar stays, the
  // conversation replaces the right side. Resolves the topic's agent; group topics redirect.
  {
    element: dynamicElement(
      () => loadRouteWithBuiltinToolSurfaces(() => import('@/routes/(main)/topic')),
      'Desktop > Topic',
      { fallback: delayed(<ConversationSegmentSkeleton />), preloadId: 'topic' },
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: topicConversationRouteMeta },
    // Optional: `/topic?agent=` is a new conversation started from Home, before its
    // first send creates the topic. One route keeps it mounted through that switch.
    path: 'topic/:topicId?',
  },

  // Marketplace (formerly Community) and its legacy `/community/*` redirect
  marketplaceRoute,
  ...legacyCommunityRoutes,

  resourceRoute,

  // An artboard's own page, outside the Docs layout.
  artboardRoute,
  skillPageRoute,

  // Memory pages (`/memory/*`), with their own section sidebar. The member's
  // memory is personal, so a space shows the same pages.
  {
    children: memoryChildren,
    element: dynamicLayout(
      () => import('@/routes/(main)/memory/_layout'),
      'Desktop > Memory > Layout',
      { preloadId: 'memory' },
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: routeMeta({ Skeleton: createSurfaceSkeleton('list') }) },
    path: 'memory',
  },

  // Video routes
  {
    children: [
      {
        element: dynamicElement(() => import('@/routes/(main)/(create)/video'), 'Desktop > Video', {
          preloadId: 'video',
        }),
        handle: {
          meta: routeMeta({ icon: Video, titleKey: 'navigation.video' }),
        },
        index: true,
      },
    ],
    element: dynamicLayout(
      () => import('@/routes/(main)/(create)/video/_layout'),
      'Desktop > Video > Layout',
      { preloadId: 'video' },
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: routeMeta({ Skeleton: GenerationSkeleton }) },
    path: 'video',
  },

  // Music routes
  {
    children: [
      {
        element: dynamicElement(() => import('@/routes/(main)/(create)/music'), 'Desktop > Music', {
          preloadId: 'music',
        }),
        handle: {
          meta: routeMeta({ icon: Music, titleKey: 'navigation.music' }),
        },
        index: true,
      },
    ],
    element: dynamicLayout(
      () => import('@/routes/(main)/(create)/music/_layout'),
      'Desktop > Music > Layout',
      { preloadId: 'music' },
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: routeMeta({ Skeleton: GenerationSkeleton }) },
    path: 'music',
  },

  // Image routes
  {
    children: [
      {
        element: dynamicElement(() => import('@/routes/(main)/(create)/image'), 'Desktop > Image', {
          preloadId: 'image',
        }),
        handle: {
          meta: routeMeta({ icon: Image, titleKey: 'navigation.image' }),
        },
        index: true,
      },
    ],
    element: dynamicLayout(
      () => import('@/routes/(main)/(create)/image/_layout'),
      'Desktop > Image > Layout',
      { preloadId: 'image' },
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: routeMeta({ Skeleton: GenerationSkeleton }) },
    path: 'image',
  },

  ...BusinessDesktopRoutesWithMainLayout,

  // Eval routes
  evalRoute,

  ...collaborationRoutes,

  // Project workspace routes
  projectWorkspaceRoute,

  {
    children: taskWorkspaceChildren,
    element: dynamicLayout(
      () => import('@/routes/(main)/(task-workspace)/_layout'),
      'Desktop > Task Workspace > Layout',
      { preloadId: 'tasks' },
    ),
  },

  // Pages live in Docs: /page → /resource, /page/:id → /resource/page/:id.
  ...(['page', 'page/:id'] as const).map((path) => ({
    element: dynamicElement(
      () => import('@/routes/(main)/page/redirect'),
      `Desktop > Page > Redirect (${path})`,
    ),
    handle: { meta: pageRouteMeta },
    path,
  })),
  // The page permission screen keeps the Pages layout.
  {
    children: [
      {
        element: dynamicElement(
          () => import('@/routes/(main)/page/[id]/permission'),
          'Desktop > Page > Permission',
        ),
        handle: { meta: pagePermissionRouteMeta },
        path: ':id/permission',
      },
    ],
    element: dynamicLayout(
      () => import('@/routes/(main)/page/_layout'),
      'Desktop > Page > Layout',
      { preloadId: 'page' },
    ),
    errorElement: <ErrorBoundary />,
    loader: pageListLoader,
    path: 'page',
  },
];

const createMainAreaChildrenDefinition = (options: MainAreaRouteOptions = {}): RouteObject[] => [
  ...sharedMainAreaChildren,

  // Apps page (personal-only — never mirrored under /:workspaceSlug)
  {
    element: dynamicElement(() => import('@/routes/(main)/apps'), 'Desktop > Apps'),
    errorElement: <ErrorBoundary />,
    handle: {
      meta: routeMeta({ icon: Download, Skeleton: AppsSkeleton, titleKey: 'navigation.apps' }),
    },
    path: 'apps',
  },

  // Settings routes (personal-only — never mirrored under /:workspaceSlug)
  {
    children: [
      // Settings lead with the personal space's own set (its first tab);
      // account settings sit behind the sidebar's bottom card.
      {
        element: dynamicElement(
          () => import('@/routes/(main)/settings/_index'),
          'Desktop > Settings > Index',
        ),
        index: true,
      },
      // Provider routes with nested structure
      {
        children: [
          {
            element: redirectElement('/settings/provider/all'),
            index: true,
          },
          {
            element: dynamicElement(
              () => import('@/routes/(main)/settings/provider').then((m) => m.ProviderDetailPage),
              'Desktop > Settings > Provider > Detail',
              // Renders inside the provider layout, so only the detail body is pending.
              { fallback: delayed(<ProviderDetailSkeleton />) },
            ),
            handle: { meta: providerDetailRouteMeta },
            path: ':providerId',
          },
        ],
        element: dynamicElement(
          () => import('@/routes/(main)/settings/provider').then((m) => m.ProviderLayout),
          'Desktop > Settings > Provider > Layout',
        ),
        handle: {
          meta: routeMeta({
            icon: Settings,
            Skeleton: ProviderSettingsSkeleton,
            titleKey: 'navigation.provider',
          }),
        },
        path: 'provider',
      },
      {
        children: [
          {
            element: dynamicElement(
              () => import('@/routes/(main)/settings'),
              'Desktop > Settings > Memory',
            ),
            handle: { meta: settingsRouteMeta, settingsTab: SettingsTabs.Memory },
            index: true,
          },
          // The memory pages draw their own header, so they skip the settings frame.
          {
            children: settingsMemoryChildren,
            element: dynamicLayout(
              () => import('@/routes/(main)/settings/memory/_layout'),
              'Desktop > Settings > Memory > Layout',
              { preloadId: 'memory' },
            ),
            handle: { meta: routeMeta({ Skeleton: createSurfaceSkeleton('list') }) },
          },
        ],
        path: 'memory',
      },
      // The personal vault is a tab of the Environments & Vault page; old
      // links open that tab.
      {
        element: redirectElement(`/settings/environments${VAULT_TAB_SEARCH}`),
        path: 'credential',
      },
      {
        element: redirectElement(`/settings/environments${VAULT_TAB_SEARCH}`),
        path: 'creds',
      },
      // Skills and connectors moved to the Marketplace. Static routes keep the
      // old URLs (and their `?open=` / `?skill=` deep links) from falling into
      // `:tab`, which renders the default tab for an unknown key.
      ...legacySettingsMarketplaceRedirects,
      // Sandbox storage moved to Docs (`/resource/sandbox-storage`).
      { element: <LegacySandboxStorageRedirect />, path: 'drive' },
      // Retired tab keys (`agent`, `image`, `common`, …) open their replacement.
      ...legacySettingsTabRedirects,
      // Devices list and detail are explicit routes so the page title resolves
      // without a `:tab` param; their skeleton comes from the devices tab entry.
      {
        element: dynamicElement(
          () => import('@/routes/(main)/settings'),
          'Desktop > Settings > Devices',
        ),
        handle: {
          meta: createSettingsRouteMeta({ tab: SettingsTabs.Devices }),
          settingsTab: SettingsTabs.Devices,
        },
        path: 'devices',
      },
      {
        element: dynamicElement(
          () => import('@/routes/(main)/settings'),
          'Desktop > Settings > Devices > Detail',
        ),
        handle: {
          meta: createSettingsRouteMeta({ tab: SettingsTabs.Devices }),
          settingsTab: SettingsTabs.Devices,
        },
        path: 'devices/:sub',
      },
      // Other settings tabs
      {
        element: dynamicElement(
          () => import('@/routes/(main)/settings'),
          'Desktop > Settings > Tab',
        ),
        handle: { meta: settingsRouteMeta },
        loader: settingsTabLoader,
        path: ':tab',
      },
      // Tabs that need a sub-segment reuse
      // the same tab page; nested feature components read `:sub` via useParams.
      {
        element: dynamicElement(
          () => import('@/routes/(main)/settings'),
          'Desktop > Settings > Tab > Sub',
        ),
        handle: { meta: settingsRouteMeta },
        path: ':tab/:sub',
      },
    ],
    element: dynamicElement(
      () => import('@/routes/(main)/settings/_layout'),
      'Desktop > Settings > Layout',
    ),
    errorElement: <ErrorBoundary />,
    handle: { meta: settingsRouteMeta },
    path: 'settings',
  },

  // Workspace slug routes — `/:workspaceSlug/*` mirrors the shared main area.
  // Must come AFTER all reserved root paths so they don't shadow e.g. /agent.
  {
    children: [
      // Web renders Home beside the router outlet; Electron injects a per-tab
      // Home element because each tab owns an independent memory router.
      {
        element: deferPlatformElement(options.createHomeElement),
        handle: { meta: workspaceHomeRouteMeta },
        index: true,
        loader: homeInboxLoader,
      },
      ...sharedMainAreaChildren,
      // Workspace settings — `/:slug/settings/*`. Dedicated layout with its
      // own sidebar (workspace avatar + 6 tabs + back-to-chat), fully
      // decoupled from personal `/settings/*`.
      {
        children: [
          {
            element:
              deferPlatformElement(options.createWorkspaceSettingsIndexElement) ??
              redirectElement('general'),
            handle: { meta: routeMeta({ icon: Settings, titleKey: 'navigation.settings' }) },
            index: true,
          },
          // Full-bleed tabs render directly inside the workspace settings
          // shell (sidebar + outlet) — they own their internal layout.
          {
            element: dynamicElement(
              () => import('@/routes/(main)/[workspaceSlug]/settings/provider'),
              'Desktop > Workspace > Settings > Provider',
            ),
            handle: {
              meta: createWorkspaceSettingsRouteMeta(
                WorkspaceSettingsTabs.Provider,
                createSurfaceSkeleton('list'),
              ),
            },
            path: 'provider',
          },
          // Path-shaped provider deep-links (`/:slug/settings/provider/:id`)
          // redirect to the query form the workspace provider page uses, so
          // they don't fall through to the catch-all and leave the workspace.
          // Static element: the redirect is tiny and lazy-loading it would
          // flash the generic brand loader before redirecting.
          {
            element: <WorkspaceProviderRedirect />,
            path: 'provider/:providerId',
          },
          // Moved to `/:slug/marketplace/skill/installed` and `/:slug/marketplace/connector`.
          ...legacySettingsMarketplaceRedirects,
          workspaceSettingsContentRoute,
        ],
        element: dynamicLayout(
          () => import('@/routes/(main)/[workspaceSlug]/settings/_layout'),
          'Desktop > Workspace > Settings > Layout',
          { preloadId: 'settings' },
        ),
        errorElement: <ErrorBoundary />,
        path: 'settings',
      },
      // Legacy `/:slug/billing/*` URLs open the matching `/:slug/settings/*` page.
      legacyWorkspaceBillingRoute,
    ],
    element: dynamicLayout(
      () => import('@/routes/(main)/[workspaceSlug]/_layout'),
      'Desktop > Workspace > Layout',
    ),
    errorElement: <ErrorBoundary />,
    path: ':workspaceSlug',
  },

  // Web leaves this element empty; Electron injects the per-tab Home route.
  {
    element: deferPlatformElement(options.createHomeElement),
    handle: {
      meta: routeMeta({
        icon: HomeIcon,
        Skeleton: NoRouteSkeleton,
        tabTitleKey: 'navigation.home',
        titleKey: 'navigation.home',
      }),
    },
    index: true,
    loader: homeInboxLoader,
  },
  // Catch-all route
  {
    element: redirectElement('/'),
    path: '*',
  },
];

/**
 * Creates one stable lazy-element tree per runtime while returning a fresh
 * top-level array for every React Router instance. This prevents per-tab
 * router creation from registering duplicate preload loaders.
 */
export const createMainAreaRouteFactory = (options: MainAreaRouteOptions = {}) => {
  const routes = createMainAreaChildrenDefinition(options);

  return (): RouteObject[] => [...routes];
};

export interface SharedDesktopRouteOptions {
  mainAreaChildren: RouteObject[];
  /** Runtime-only routes, such as Web `/verify-im` or Electron `/desktop-onboarding`. */
  platformRoutes?: RouteObject[];
}

/**
 * Builds the common Web/Electron top-level route tree. Platform entry files
 * supply only the root children and runtime-only routes.
 */
export const createSharedDesktopRoutes = ({
  mainAreaChildren,
  platformRoutes = [],
}: SharedDesktopRouteOptions): RouteObject[] => [
  {
    children: withSegmentFallback(mainAreaChildren),
    // `BootShell` unmounts the moment the cache gate releases, which is often
    // before this chunk resolves. Falling back to the same skeleton keeps the
    // handoff invisible instead of flashing the brand logo a second time.
    element: dynamicLayout(() => import('@/routes/(main)/_layout'), 'Desktop > Main > Layout', {
      fallback: <AppShellSkeleton id={APP_SHELL_FALLBACK_ID} />,
    }),
    errorElement: <ErrorBoundary />,
    path: '/',
  },
  ...BusinessDesktopRoutesWithoutMainLayout,
  ...platformRoutes,
  onboardingRoute,
];

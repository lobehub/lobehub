import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { isValidElement, type ReactElement, Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import type { RouteObject } from 'react-router';
import { matchRoutes, MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import BrandTextLoading from '@/components/Loading/BrandTextLoading';
import AppsSkeleton from '@/components/Skeleton/Apps';
import AgentConversationLayoutSkeleton from '@/components/Skeleton/Conversation/AgentLayout';
import ConversationLayoutSkeleton from '@/components/Skeleton/Conversation/Layout';
import ConversationSegmentSkeleton from '@/components/Skeleton/Conversation/Segment';
import DelayedFallback from '@/components/Skeleton/Delayed';
import GoalSkeleton from '@/components/Skeleton/Goal';
import GoalDetailSkeleton from '@/components/Skeleton/GoalDetail';
import MemorySkeleton from '@/components/Skeleton/Memory';
import ProfileSkeleton, { GroupProfileRouteSkeleton } from '@/components/Skeleton/Profile';
import ProjectHomeSkeleton from '@/components/Skeleton/ProjectHome';
import ResourceHomeSkeleton from '@/components/Skeleton/ResourceHome';
import RouteSegmentSkeleton from '@/components/Skeleton/RouteSegment';
import SettingsPageSkeleton from '@/components/Skeleton/Settings/Page';
import ProviderSettingsSkeleton, {
  ProviderDetailSkeleton,
} from '@/components/Skeleton/Settings/Provider';
import { getSettingsTabSkeleton } from '@/components/Skeleton/Settings/tabs';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import TasksSkeleton from '@/components/Skeleton/Tasks';
import TopicsSkeleton from '@/components/Skeleton/Topics';
import TaskDetailSkeleton from '@/features/AgentTasks/AgentTaskDetail/TaskDetailSkeleton';
import ArtboardPageSkeleton from '@/features/Artboard/Library/PageSkeleton';
import DevicesPageSkeleton from '@/features/DeviceManager/Skeleton';
import { WORKSPACE_SETTINGS_TABS } from '@/features/Workspace/workspaceAwarePath';
import AppShellSkeleton from '@/spa/BootShell/AppShellSkeleton';
import {
  LegacyCommunityRedirect,
  LegacyMemoryRedirect,
  LegacyPathRedirect,
} from '@/spa/router/legacyPathRedirect';
import { createTabRouter } from '@/spa/router/tabRouter';
import { resolveRouteSkeleton } from '@/spa/router/useRouteSkeleton';

import {
  createMainAreaChildren as createWebMainAreaChildren,
  desktopRoutes as webDesktopRoutes,
} from './desktopRouter.config';
import {
  createMainAreaChildren as createElectronMainAreaChildren,
  desktopRoutes as electronDesktopRoutes,
} from './desktopRouter.config.desktop';
import { createMainAreaRouteFactory, ResourceCategorySkeleton } from './desktopRouter.shared';

type MainAreaFactory = () => RouteObject[];

const mainAreaVariants: Array<[string, MainAreaFactory]> = [
  ['Web', createWebMainAreaChildren],
  ['Electron', createElectronMainAreaChildren],
];

const createMainAreaRoutes = (factory: MainAreaFactory): RouteObject[] => [
  { children: factory(), path: '/' },
];

const findWorkspaceSettingsRoute = (factory: MainAreaFactory) => {
  const workspaceRoute = factory().find((route) => route.path === ':workspaceSlug');
  return workspaceRoute?.children?.find((route) => route.path === 'settings');
};

const collectPaths = (routes: RouteObject[]): string[] =>
  routes.flatMap((route) =>
    route.path
      ? [route.path, ...collectPaths(route.children ?? [])]
      : collectPaths(route.children ?? []),
  );

const routeShape = (routes: RouteObject[]): unknown =>
  routes.map((route) => ({
    children: route.children ? routeShape(route.children) : undefined,
    index: route.index === true || undefined,
    path: route.path,
  }));

async function readRouterSources() {
  return Promise.all(
    [
      'desktopRouter.shared.tsx',
      'desktopRouter.config.tsx',
      'desktopRouter.config.desktop.tsx',
      'projectWorkspaceRoutes.tsx',
      'taskWorkspaceRoutes.tsx',
      'workspaceSettingsRoutes.tsx',
      'resourceRoutes.tsx',
      'agentPageRoutes.tsx',
      'memoryRoutes.tsx',
      'onboardingRoute.tsx',
      'collaborationRoutes.tsx',
      'evalRoutes.tsx',
      'marketplaceRoutes.tsx',
      'legacySettingsRoutes.tsx',
    ].map((filename) => readFile(path.join(process.cwd(), 'src/spa/router', filename), 'utf8')),
  );
}

describe('desktop router shared definition', () => {
  it('defers platform route factories until React renders their route elements', () => {
    const createHomeElement = vi.fn(() => <div>Home</div>);
    const createWorkspaceSettingsIndexElement = vi.fn(() => <div>Workspace settings</div>);
    const createRoutes = createMainAreaRouteFactory({
      createHomeElement,
      createWorkspaceSettingsIndexElement,
    });
    const routes = createRoutes();

    expect(createHomeElement).not.toHaveBeenCalled();
    expect(createWorkspaceSettingsIndexElement).not.toHaveBeenCalled();

    const rootHome = routes.find((route) => route.index);
    const workspace = routes.find((route) => route.path === ':workspaceSlug');
    const workspaceHome = workspace?.children?.find((route) => route.index);
    const workspaceSettings = workspace?.children?.find((route) => route.path === 'settings');
    const workspaceSettingsIndex = workspaceSettings?.children?.find((route) => route.index);

    expect((rootHome?.element as ReactElement).type).toBe(createHomeElement);
    expect((workspaceHome?.element as ReactElement).type).toBe(createHomeElement);
    expect((workspaceSettingsIndex?.element as ReactElement).type).toBe(
      createWorkspaceSettingsIndexElement,
    );
  });

  it.each(mainAreaVariants)(
    '%s agent sub-pages declare route meta so tab titles are not bare branding',
    (_, createMainAreaChildren) => {
      for (const pathname of [
        '/agent/agent-1/profile',
        '/agent/agent-1/channel',
        '/agent/agent-1/channel/slack',
        '/agent/agent-1/statistics',
        '/group/group-1/profile',
      ]) {
        const matches = matchRoutes(createMainAreaRoutes(createMainAreaChildren), pathname);
        const meta = matches
          ?.map((match) => (match.route.handle as { meta?: unknown } | undefined)?.meta)
          .findLast(Boolean);

        expect(matches, `${pathname} must match a route`).toBeTruthy();
        expect(meta, `${pathname} must declare handle.meta`).toBeDefined();
      }
    },
  );

  it.each(mainAreaVariants)('%s keeps legacy agent stats deep-links matching', (_, factory) => {
    const matches = matchRoutes(createMainAreaRoutes(factory), '/agent/agent-1/stats');

    expect(matches?.at(-1)?.route.path).toBe('stats');
  });

  it.each(mainAreaVariants)(
    '%s serves the self-learning experience list and redirects legacy /rules links to it',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);
      const listMatches = matchRoutes(routes, '/agent/agent-1/self-evolving/domain-1/experience');
      const lessonMatches = matchRoutes(
        routes,
        '/agent/agent-1/self-evolving/domain-1/experience/lesson-1',
      );
      const rulesMatches = matchRoutes(routes, '/agent/agent-1/self-evolving/domain-1/rules');
      const legacyLessonMatches = matchRoutes(
        routes,
        '/agent/agent-1/self-evolving/domain-1/rules/lesson-1',
      );

      expect(listMatches?.at(-1)?.route.path).toBe('experience');
      expect(listMatches?.at(-1)?.route.handle).toMatchObject({ meta: expect.any(Object) });
      expect(lessonMatches?.at(-1)?.route.path).toBe('experience/:lessonId');
      expect(lessonMatches?.at(-1)?.params).toMatchObject({
        domainId: 'domain-1',
        lessonId: 'lesson-1',
      });
      // Legacy deep-links: `/rules` redirects relative to the domain route, i.e. to
      // `/self-evolving/:domainId/experience`; `/rules/:lessonId` keeps its own redirect page.
      expect(rulesMatches?.at(-1)?.route.path).toBe('rules');
      expect(
        (rulesMatches?.at(-1)?.route.element as ReactElement<{ to: string }> | undefined)?.props.to,
      ).toBe('../experience');
      expect(rulesMatches?.at(-2)?.pathname).toBe('/agent/agent-1/self-evolving/domain-1');
      expect(legacyLessonMatches?.at(-1)?.route.path).toBe('rules/:lessonId');
    },
  );

  it.each(mainAreaVariants)(
    '%s serves self-learning creation as a dedicated page',
    (_, factory) => {
      const matches = matchRoutes(
        createMainAreaRoutes(factory),
        '/agent/agent-1/self-evolving/new',
      );

      expect(matches?.at(-1)?.route.path).toBe('self-evolving/new');
      expect(matches?.at(-1)?.route.handle).toMatchObject({ meta: expect.any(Object) });
      expect(matches?.at(-1)?.params).not.toHaveProperty('domainId');
    },
  );

  it.each(mainAreaVariants)(
    '%s renders the project home skeleton on the composer layout',
    (_, factory) => {
      // Regression: the home is a centered composer page (title, subtitle, then the
      // tray + card), but its route skeleton was the generic avatar/detail surface,
      // so the first paint and the loaded page had different layouts.
      const matches = matchRoutes(createMainAreaRoutes(factory), '/project/prj_1');
      const Skeleton = resolveRouteSkeleton(
        matches?.map(({ route }) => ({ handle: route.handle })) ?? [],
      );

      expect(Skeleton).toBe(ProjectHomeSkeleton);
    },
  );

  it.each(mainAreaVariants)('%s keeps legacy self-learning deep-links matching', (_, factory) => {
    const matches = matchRoutes(
      createMainAreaRoutes(factory),
      '/agent/agent-1/self-learning/domain-1/experience/lesson-1',
    );

    expect(matches?.at(-1)?.route.path).toBe('self-learning/*');
    expect(matches?.at(-1)?.params['*']).toBe('domain-1/experience/lesson-1');
  });

  it.each(mainAreaVariants)(
    '%s exposes project task, goal, dashboard, and acceptance workspaces',
    (_, factory) => {
      const projectRoute = factory().find((route) => route.path === 'project/:projectId');
      const projectIndexRoute = projectRoute?.children?.find((route) => route.index);
      const projectPaths = projectRoute?.children
        ?.map((route) => route.path)
        .filter((routePath): routePath is string => Boolean(routePath));

      expect(projectPaths).toEqual([
        'topic/:topicId?',
        'conversation/:topicId?',
        'tasks',
        'settings/:section?',
        'goals',
        'dashboard',
        'acceptance',
      ]);
      for (const section of ['general', 'members', 'knowledge', 'environments', 'directories']) {
        const matches = matchRoutes(
          createMainAreaRoutes(factory),
          `/project/project-1/settings/${section}`,
        );
        expect(matches?.at(-1)?.params.section).toBe(section);
      }
      // The project root is its home page (composer + overview), not a redirect.
      expect(
        (projectIndexRoute?.element as ReactElement<{ to?: string }> | undefined)?.props.to,
      ).toBeUndefined();
      expect(projectIndexRoute?.handle?.meta?.titleKey).toBe('project:sections.home');
    },
  );

  it.each(mainAreaVariants)(
    '%s opens a project acceptance record inside the project section',
    (_, factory) => {
      const list = matchRoutes(createMainAreaRoutes(factory), '/project/prj_1/acceptance');
      const record = matchRoutes(createMainAreaRoutes(factory), '/project/prj_1/acceptance/acc_1');
      const check = matchRoutes(
        createMainAreaRoutes(factory),
        '/project/prj_1/acceptance/acc_1/check/chk_1',
      );

      expect(list?.at(-1)?.route.index).toBe(true);
      expect(record?.at(-1)?.route.path).toBe(':acceptanceId');
      expect(record?.at(-1)?.params.acceptanceId).toBe('acc_1');
      expect(check?.at(-1)?.params.checkId).toBe('chk_1');
    },
  );

  it.each(mainAreaVariants)('%s matches project dashboard list and board pages', (_, factory) => {
    const list = matchRoutes(createMainAreaRoutes(factory), '/project/prj_1/dashboard');
    const board = matchRoutes(createMainAreaRoutes(factory), '/acme/project/prj_1/dashboard/d-1');

    expect(list?.at(-1)?.route.index).toBe(true);
    expect(list?.at(-1)?.route.handle).toMatchObject({ meta: expect.any(Object) });
    expect(board?.at(-1)?.route.path).toBe(':dashboardId');
    expect(board?.at(-1)?.params).toMatchObject({ dashboardId: 'd-1', projectId: 'prj_1' });
  });

  it.each(mainAreaVariants)('%s exposes the projects view-all route', (_, factory) => {
    const personalMatches = matchRoutes(createMainAreaRoutes(factory), '/projects');
    const workspaceMatches = matchRoutes(createMainAreaRoutes(factory), '/acme/projects');

    expect(personalMatches?.at(-1)?.route.index).toBe(true);
    expect(personalMatches?.at(-1)?.route.handle).toMatchObject({ meta: expect.any(Object) });
    expect(workspaceMatches?.at(-1)?.route.index).toBe(true);
    expect(workspaceMatches?.at(-1)?.route.handle).toMatchObject({ meta: expect.any(Object) });
  });

  it.each(mainAreaVariants)(
    '%s personal memory settings are not shadowed by workspace memory routes',
    (_, factory) => {
      const matches = matchRoutes(createMainAreaRoutes(factory), '/settings/memory');
      const paths = matches?.map((match) => match.route.path);

      expect(paths).toContain('settings');
      expect(paths).not.toContain(':workspaceSlug');
      expect(paths).toContain('memory');
      expect(matches?.at(-1)?.route.handle).toMatchObject({ settingsTab: 'memory' });
    },
  );

  it.each(mainAreaVariants)(
    '%s forwards the memory sections settings used to list to /memory',
    (_, factory) => {
      for (const [section, to] of [
        ['overview', '/memory'],
        ['identities', '/memory/identities'],
        ['preferences', '/memory/preferences'],
        ['contexts', '/memory/contexts'],
        ['activities', '/memory/activities'],
        ['rules', '/memory/rules'],
      ]) {
        const matches = matchRoutes(createMainAreaRoutes(factory), `/settings/memory/${section}`);
        const element = matches?.at(-1)?.route.element as ReactElement<{ to?: string }>;
        expect(element.type).toBe(LegacyMemoryRedirect);
        expect(element.props.to).toBe(to);
      }
    },
  );

  it.each(mainAreaVariants)(
    '%s mounts the memory pages at /memory, in a space too',
    (_, factory) => {
      for (const prefix of ['', '/acme']) {
        const home = matchRoutes(createMainAreaRoutes(factory), `${prefix}/memory`);
        expect(home?.map((match) => match.route.path)).toContain('memory');
        expect(home?.at(-1)?.route.index).toBe(true);

        for (const section of ['identities', 'preferences', 'contexts', 'activities', 'rules']) {
          const matches = matchRoutes(createMainAreaRoutes(factory), `${prefix}/memory/${section}`);
          expect(matches?.map((match) => match.route.path)).not.toContain('settings');
          expect(matches?.at(-1)?.route.path).toBe(section);
        }
      }
    },
  );

  it.each(mainAreaVariants)('%s opens the skills landing at the bare /skills', (_, factory) => {
    for (const prefix of ['', '/acme']) {
      const index = matchRoutes(createMainAreaRoutes(factory), `${prefix}/skills`);
      expect(index?.map((match) => match.route.path)).toContain('skills');
      expect(index?.at(-1)?.route.index).toBe(true);

      const detail = matchRoutes(createMainAreaRoutes(factory), `${prefix}/skills/skill-1`);
      expect(detail?.at(-1)?.route.path).toBe(':id');
    }
  });

  it.each(mainAreaVariants)(
    '%s personal devices list and detail resolve the devices tab skeleton',
    (_, factory) => {
      for (const [url, leaf] of [
        ['/settings/devices', 'devices'],
        ['/settings/devices/device-1', 'devices/:sub'],
      ] as const) {
        const matches = matchRoutes(createMainAreaRoutes(factory), url);
        const handle = matches?.at(-1)?.route.handle as {
          meta?: { Skeleton?: unknown };
          settingsTab?: string;
        };

        expect(matches?.at(-1)?.route.path).toBe(leaf);
        expect(handle.settingsTab).toBe('devices');
        // The settings page skeleton picks the devices entry by pathname, so the
        // explicit routes render the card grid, not the generic settings form.
        expect(handle.meta?.Skeleton).toBe(SettingsPageSkeleton);
      }
      expect(getSettingsTabSkeleton('devices')).toBeDefined();
    },
  );

  it('generates identical main-area path and nesting behavior for Web and Electron', () => {
    expect(routeShape(createElectronMainAreaChildren())).toEqual(
      routeShape(createWebMainAreaChildren()),
    );
  });

  it('keeps all route modules behind lazy import boundaries', async () => {
    const sources = await readRouterSources();
    const combinedSource = sources.join('\n');
    const eagerDefaultRouteImports = [
      ...combinedSource.matchAll(/^import\s+[A-Z]\w*\s+from\s+'@\/routes\//gm),
    ];
    const lazyRouteImports = [
      ...combinedSource.matchAll(
        /(?:dynamicElement|dynamicLayout)\(\s*\(\) => (?:loadRouteWithBuiltinToolSurfaces\(\(\) => )?import\(['"]@\/routes\//g,
      ),
    ];

    expect(eagerDefaultRouteImports).toHaveLength(0);
    expect(combinedSource).not.toContain(
      "import { ProviderDetailPage, ProviderLayout } from '@/routes/(main)/settings/provider'",
    );
    expect(lazyRouteImports.length).toBeGreaterThan(100);
  });

  it('owns prioritized preload registration only in the shared route definition', async () => {
    const [sharedSource, webSource, electronSource] = await readRouterSources();

    expect([...sharedSource.matchAll(/preloadId:\s*'[^']+'/g)].length).toBeGreaterThan(0);
    expect(webSource).not.toContain('preloadId:');
    expect(electronSource).not.toContain('preloadId:');
  });

  it('does not opt Electron out of the post-render route preload scheduler', async () => {
    const source = await readFile(
      path.join(process.cwd(), 'src/spa/initialize/routePreload.ts'),
      'utf8',
    );

    expect(source).not.toContain("typeof window === 'undefined' || __ELECTRON__");
  });

  it('keeps platform differences limited to root composition and runtime-only routes', () => {
    const webRoot = webDesktopRoutes.find((route) => route.path === '/');
    const electronRoot = electronDesktopRoutes.find((route) => route.path === '/');
    const webPaths = webDesktopRoutes.map((route) => route.path);
    const electronPaths = electronDesktopRoutes.map((route) => route.path);

    expect(webRoot?.children).toHaveLength(createWebMainAreaChildren().length);
    expect(electronRoot?.children).toMatchObject([
      { element: null, index: true },
      { element: null, path: '*' },
    ]);
    expect(webPaths).toContain('/verify-im');
    // `/share/*` moved to the standalone Share app (apps/share).
    expect(webPaths).not.toContain('/share/t');
    expect(webPaths).not.toContain('/share/page');
    // …and the agent-share visitor surface is no longer defined here: it runs
    // a visitor's conversation on the creator's account, so it ships with the
    // deployment that does that accounting and registers itself through
    // `BusinessDesktopRoutesWithoutMainLayout`.
    expect(webPaths).not.toContain('/a/:slugOrId/:topicId?');
    expect(electronPaths).not.toContain('/a/:slugOrId/:topicId?');
    expect(webPaths).not.toContain('/verify');
    // Acceptance sits under a pathless layout that owns its workspace context,
    // personal at `/acceptance` and mirrored at `/:workspaceSlug/acceptance`.
    const acceptanceLayout = webDesktopRoutes.find((route) =>
      route.children?.some((child) => child.path === '/acceptance'),
    );
    expect(acceptanceLayout?.path).toBeUndefined();
    expect(
      acceptanceLayout?.children?.find((child) => child.path === ':workspaceSlug')?.children,
    ).toMatchObject([{ path: 'acceptance' }]);
    expect(webPaths).toContain('/onboarding');
    expect(webPaths).not.toContain('/desktop-onboarding');
    expect(electronPaths).not.toContain('/verify-im');
    expect(electronPaths).not.toContain('/share/t');
    expect(electronPaths).not.toContain('/share/page');
    expect(electronPaths).not.toContain('/verify');
    expect(electronPaths).not.toContain('/acceptance');
    // Electron runs account onboarding after its local first-run setup.
    expect(electronPaths).toContain('/onboarding');
    expect(electronPaths).toContain('/desktop-onboarding');
  });

  it.each([
    ['Web', webDesktopRoutes],
    ['Electron', electronDesktopRoutes],
  ])('%s hands the boot shell over to the same skeleton, not the brand logo', (_, routes) => {
    const root = routes.find((route) => route.path === '/');
    const { fallback } = (root?.element as ReactElement<{ fallback: ReactElement }>).props;

    expect(fallback.type).toBe(AppShellSkeleton);
  });

  // `dynamicElement` / `dynamicLayout` wrap each route element in their own
  // Suspense, which always beats an outlet-level boundary — so without the
  // rewrite the brand wordmark reappears inside the container for 1–2s on a
  // cold deep link, right after the boot shell hands over.
  // Page-level fallbacks sit behind the 200ms gate, so the skeleton under test
  // is the gate's child rather than the fallback element itself.
  const fallbackType = (fallback?: ReactElement): unknown => {
    if (!fallback) return undefined;
    if (fallback.type !== DelayedFallback) return fallback.type;

    return (fallback.props as { children: ReactElement }).children.type;
  };

  const collectFallbacks = (list: RouteObject[]): unknown[] => {
    const fallbacks: unknown[] = [];
    const walk = (routes: RouteObject[]) => {
      for (const route of routes) {
        const element = route.element as ReactElement<{ fallback?: ReactElement }> | undefined;
        if (element?.props?.fallback) fallbacks.push(fallbackType(element.props.fallback));
        if (route.children) walk(route.children);
      }
    };
    walk(list);
    return fallbacks;
  };

  it.each([
    // Electron's root tree holds only TabHost stubs — its real content routes
    // live in the per-tab memory routers, which build their own tree.
    ['Web', () => webDesktopRoutes.find((route) => route.path === '/')?.children ?? []],
    ['Electron', () => createTabRouter('/').routes[0]?.children ?? []],
  ])(
    '%s main-area routes load behind content or segment feedback, not branding',
    (_, getRoutes) => {
      const fallbacks = collectFallbacks(getRoutes());

      expect(fallbacks.length).toBeGreaterThan(0);
      expect(fallbacks).not.toContain(BrandTextLoading);
      expect(new Set(fallbacks)).toEqual(
        new Set([
          AgentConversationLayoutSkeleton,
          ConversationLayoutSkeleton,
          ConversationSegmentSkeleton,
          ProviderDetailSkeleton,
          RouteSegmentSkeleton,
        ]),
      );
    },
  );

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])(
    '%s selects the closest conversation segment feedback for each pending boundary',
    (_, createRuntimeRoutes) => {
      for (const [pathname, expectedFallbacks] of [
        [
          '/agent/agent-1/topic-1',
          [RouteSegmentSkeleton, AgentConversationLayoutSkeleton, ConversationSegmentSkeleton],
        ],
        ['/group/group-1/topic-1', [RouteSegmentSkeleton, ConversationLayoutSkeleton]],
      ] as const) {
        const matches = matchRoutes(createRuntimeRoutes(pathname), pathname);
        const fallbackTypes = matches
          ?.map(({ route }) =>
            fallbackType(
              (route.element as ReactElement<{ fallback?: ReactElement }> | undefined)?.props
                .fallback,
            ),
          )
          .filter(Boolean);

        expect(fallbackTypes?.slice(-expectedFallbacks.length), pathname).toEqual(
          expectedFallbacks,
        );
      }
    },
  );

  it.each([
    ['Web', () => webDesktopRoutes.find((route) => route.path === '/')?.children ?? []],
    ['Electron', () => createTabRouter('/').routes[0]?.children ?? []],
  ])('%s declares a skeleton on every lazy main-area page', (_, getRoutes) => {
    const undeclared: string[] = [];
    const walk = (routes: RouteObject[], base: string, chain: RouteObject[]) => {
      for (const route of routes) {
        const pathname = route.index ? `${base}/(index)` : `${base}/${route.path ?? ''}`;
        const nextChain = [...chain, route];
        if (route.children?.length) {
          walk(route.children, route.index ? base : pathname, nextChain);
          continue;
        }
        const isLazyPage = isValidElement(route.element) && route.element.type === Suspense;
        if (isLazyPage && !resolveRouteSkeleton(nextChain)) undeclared.push(pathname);
      }
    };
    walk(getRoutes(), '', []);

    expect(undeclared).toEqual([]);
  });

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])('%s resolves specialized skeletons from the deepest route meta', (_, getRoutes) => {
    for (const [pathname, expectedSkeleton] of [
      ['/agent/agent-1/topics', TopicsSkeleton],
      ['/agent/agent-1/tasks', TasksSkeleton],
      ['/agent/agent-1/task/task-1', TaskDetailSkeleton],
      ['/agent/agent-1/goals', GoalSkeleton],
      ['/agent/agent-1/goal/goal-1', GoalDetailSkeleton],
      ['/agent/agent-1/profile', ProfileSkeleton],
      ['/agent/agent-1/topic-1', AgentConversationLayoutSkeleton],
      ['/group/group-1/profile', GroupProfileRouteSkeleton],
      ['/group/group-1/topic-1', ConversationLayoutSkeleton],
      ['/settings/profile', SettingsPageSkeleton],
      ['/settings/provider/all', ProviderSettingsSkeleton],
      ['/settings/provider/openai', ProviderSettingsSkeleton],
      ['/apps', AppsSkeleton],
      ['/memory', MemorySkeleton],
      ['/resource', ResourceHomeSkeleton],
      ['/resource/drive', ResourceCategorySkeleton],
      ['/resource/drive/files', ResourceCategorySkeleton],
      ['/resource/drive/images', ResourceCategorySkeleton],
      ['/resource/works', ResourceCategorySkeleton],
      ['/resource/library', ResourceCategorySkeleton],
      ['/artboards/artboard-1', ArtboardPageSkeleton],
    ] as const) {
      const matches = matchRoutes(getRoutes(pathname), pathname);
      expect(
        resolveRouteSkeleton(matches?.map(({ route }) => ({ handle: route.handle })) ?? []),
        pathname,
      ).toBe(expectedSkeleton);
    }
  });

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])(
    '%s gives section-stacked workspace settings tabs a sections skeleton without a second frame',
    (_, getRoutes) => {
      // Regression: these tabs used the generic avatar/detail surface, which
      // looked nothing like the stacked groups the page renders.
      const genericSurfaces = new Set([
        createSurfaceSkeleton('detail'),
        createSurfaceSkeleton('grid'),
      ]);

      for (const tab of ['plans', 'billing', 'budget', 'credits', 'usage']) {
        const pathname = `/team/settings/${tab}`;
        const matches = matchRoutes(getRoutes(pathname), pathname);
        const Skeleton = resolveRouteSkeleton(
          matches?.map(({ route }) => ({ handle: route.handle })) ?? [],
        );

        expect(Skeleton, pathname).toBeDefined();
        expect(genericSurfaces.has(Skeleton!), pathname).toBe(false);

        // Inside the content layout (`chrome='body'`) only the sections render:
        // the layout already owns the navigation header and padded container.
        const html = renderToString(
          <MemoryRouter initialEntries={[pathname]}>
            {Skeleton && <Skeleton chrome={'body'} />}
          </MemoryRouter>,
        );

        expect(html, pathname).toContain('data-testid="settings-sections-skeleton"');
        expect(html, pathname).not.toContain('max-width:1024px');
      }
    },
  );

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])(
    '%s paints the resource skeleton on its first render, without a chunk wait',
    (_, getRoutes) => {
      const matches = matchRoutes(getRoutes('/resource/drive/files'), '/resource/drive/files');
      const Skeleton = resolveRouteSkeleton(
        matches?.map(({ route }) => ({ handle: route.handle })) ?? [],
      );

      const html = renderToString(
        <MemoryRouter initialEntries={['/resource/drive/files']}>
          {Skeleton && <Skeleton />}
        </MemoryRouter>,
      );

      expect(html).toContain('aria-busy');
    },
  );

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])('%s keeps the provider detail chunk inside the provider layout skeleton', (_, getRoutes) => {
    const matches = matchRoutes(
      getRoutes('/settings/provider/openai'),
      '/settings/provider/openai',
    );
    const detail = matches?.at(-1)?.route.element as
      ReactElement<{ fallback?: ReactElement<{ children?: ReactElement }> }> | undefined;

    expect(detail?.props.fallback?.type).toBe(DelayedFallback);
    expect(detail?.props.fallback?.props.children?.type).toBe(ProviderDetailSkeleton);
  });

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])(
    '%s keeps the settings layout and tab chunks on the settings page skeleton',
    (_, getRoutes) => {
      const matches = matchRoutes(getRoutes('/settings/profile'), '/settings/profile');
      const fallbackTypes = matches
        ?.map(
          ({ route }) =>
            (route.element as ReactElement<{ fallback?: ReactElement }> | undefined)?.props.fallback
              ?.type,
        )
        .filter(Boolean);

      expect(fallbackTypes?.slice(-2)).toEqual([RouteSegmentSkeleton, RouteSegmentSkeleton]);
    },
  );

  it.each([
    ['Web', (_pathname: string) => webDesktopRoutes],
    ['Electron', (pathname: string) => createTabRouter(pathname).routes],
  ])('%s keeps /apps on the route-segment fallback', (_, getRoutes) => {
    const matches = matchRoutes(getRoutes('/apps'), '/apps');
    const fallbackTypes = matches
      ?.map(
        ({ route }) =>
          (route.element as ReactElement<{ fallback?: ReactElement }> | undefined)?.props.fallback
            ?.type,
      )
      .filter(Boolean);

    expect(fallbackTypes?.at(-1)).toBe(RouteSegmentSkeleton);
  });

  it('injects Home only into Electron per-tab content routes', () => {
    const webChildren = createWebMainAreaChildren();
    const electronChildren = createElectronMainAreaChildren();
    const webWorkspace = webChildren.find((route) => route.path === ':workspaceSlug');
    const electronWorkspace = electronChildren.find((route) => route.path === ':workspaceSlug');

    expect(webChildren.find((route) => route.index)?.element).toBeUndefined();
    expect(webWorkspace?.children?.find((route) => route.index)?.element).toBeUndefined();
    expect(electronChildren.find((route) => route.index)?.element).toBeDefined();
    expect(electronWorkspace?.children?.find((route) => route.index)?.element).toBeDefined();
  });

  it.each(mainAreaVariants)(
    '%s registers every workspace-aware settings tab',
    (_, createMainAreaChildren) => {
      const settingsRoute = findWorkspaceSettingsRoute(createMainAreaChildren);
      const registeredTabs = [
        ...new Set(
          collectPaths(settingsRoute?.children ?? []).map(
            (registeredPath) => registeredPath.split('/')[0],
          ),
        ),
      ].sort();

      expect(settingsRoute, 'Workspace settings route must exist').toBeDefined();
      expect(registeredTabs).toEqual([...WORKSPACE_SETTINGS_TABS].sort());
    },
  );

  it.each(mainAreaVariants)(
    '%s serves installed skills and connectors in the Marketplace, beside the skill detail',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);

      for (const [url, leaf, titleKey] of [
        [
          '/marketplace/skill/installed',
          'skill/installed',
          'navigation.marketplaceInstalledSkills',
        ],
        [
          '/acme/marketplace/skill/installed',
          'skill/installed',
          'navigation.marketplaceInstalledSkills',
        ],
        [
          '/marketplace/connector/installed',
          'connector/installed',
          'navigation.marketplaceConnectors',
        ],
        [
          '/acme/marketplace/connector/installed',
          'connector/installed',
          'navigation.marketplaceConnectors',
        ],
      ] as const) {
        const matches = matchRoutes(routes, url);
        const handle = matches?.at(-1)?.route.handle as {
          meta?: { Skeleton?: unknown; titleKey?: string };
        };

        expect(matches?.at(-1)?.route.path, url).toBe(leaf);
        // Inside the marketplace root (its sidebar), not the list or detail layouts.
        expect(matches?.at(-2)?.route.path, url).toBe('marketplace');
        expect(handle.meta?.titleKey, url).toBe(titleKey);
        expect(handle.meta?.Skeleton, url).toBeDefined();
      }

      // A real skill identifier still opens the catalog detail page.
      expect(matchRoutes(routes, '/marketplace/skill/some-skill')?.at(-1)?.route.path).toBe(
        'skill/:slug',
      );
      // Discover pages: no category column layout, the Codex groups are the page.
      expect(matchRoutes(routes, '/marketplace/skill')?.at(-1)?.route.path).toBe('skill');
      const appDiscover = matchRoutes(routes, '/marketplace/app')?.at(-1)?.route;
      expect(appDiscover?.path).toBe('app');
      expect(
        (appDiscover?.handle as { meta?: { titleKey?: string } } | undefined)?.meta?.titleKey,
      ).toBe('navigation.marketplaceApps');
    },
  );

  it.each(mainAreaVariants)(
    '%s distinguishes Apps, their capabilities, and MCP routes',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);

      for (const prefix of ['', '/acme']) {
        for (const [url, pattern] of [
          ['app', 'app'],
          ['app/slack', 'app/:appId'],
          ['mcp', 'mcp'],
          ['mcp/installed', 'mcp/installed'],
        ]) {
          expect(matchRoutes(routes, `${prefix}/marketplace/${url}`)?.at(-1)?.route.path).toBe(
            pattern,
          );
        }
      }

      expect(matchRoutes(routes, '/marketplace/mcp/notion')?.at(-1)?.route.path).toBe('mcp/:slug');
    },
  );

  it.each(mainAreaVariants)(
    '%s redirects settings skill / connector URLs to the Marketplace',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);

      for (const [url, to] of [
        ['/settings/skill', '/marketplace/skill/installed'],
        ['/settings/skill/sub', '/marketplace/skill/installed'],
        ['/settings/connector', '/marketplace/connector/installed'],
        ['/settings/connector/sub', '/marketplace/connector/installed'],
        ['/acme/settings/skill', '/marketplace/skill/installed'],
        ['/acme/settings/connector', '/marketplace/connector/installed'],
      ] as const) {
        const element = matchRoutes(routes, url)?.at(-1)?.route.element as
          ReactElement<{ to: string }> | undefined;

        // Before the static routes existed, `/settings/skill` fell into `:tab` and
        // rendered the default tab once the componentMap entry was gone.
        expect(element?.type, url).toBe(LegacyPathRedirect);
        expect(element?.props.to, url).toBe(to);
      }
    },
  );

  it.each(mainAreaVariants)(
    '%s forwards every old /community URL to the Marketplace',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);

      const entry = matchRoutes(routes, '/marketplace')?.at(-1)?.route.element;
      expect(matchRoutes(routes, '/community')?.at(-1)?.route.element).toBe(entry);

      for (const url of [
        '/community/mcp/notion',
        '/acme/community/skill',
        // Compete with `/:workspaceSlug/agent[/:aid]`; a lone `community/*`
        // splat lost and read `community` as a workspace slug.
        '/community/agent',
        '/community/agent/some-agent',
        '/acme/community/agent/some-agent',
        '/community/workspace/settings',
      ]) {
        const element = matchRoutes(routes, url)?.at(-1)?.route.element as ReactElement | undefined;
        expect(element?.type, url).toBe(LegacyCommunityRedirect);
      }
    },
  );

  it.each(mainAreaVariants)(
    '%s serves Conversation settings and forwards old chat-preference links to it',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);

      expect(matchRoutes(routes, '/acme/settings/conversation')?.at(-1)?.route.path).toBe(
        'conversation',
      );

      const legacy = matchRoutes(routes, '/acme/settings/chat-preference')?.at(-1)?.route
        .element as ReactElement<{ to: string }> | undefined;
      expect(legacy?.props.to).toBe('../conversation');
    },
  );

  it.each(mainAreaVariants)(
    '%s keeps workspace provider deep-links inside the workspace',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);
      const listMatches = matchRoutes(routes, '/acme/settings/provider');
      const detailMatches = matchRoutes(routes, '/acme/settings/provider/lobehub');

      expect(listMatches?.at(-1)?.route.path).toBe('provider');
      // Before the redirect route existed, the detail path fell through to the
      // root catch-all (`*`) and kicked the user out of the workspace.
      expect(detailMatches?.at(-1)?.route.path).toBe('provider/:providerId');
      expect(detailMatches?.at(-1)?.params).toMatchObject({
        providerId: 'lobehub',
        workspaceSlug: 'acme',
      });
    },
  );

  it.each(mainAreaVariants)(
    '%s gives the workspace devices list the page skeleton DeviceManager hands over to',
    (_, factory) => {
      const matches = matchRoutes(createMainAreaRoutes(factory), '/acme/settings/devices');
      const handle = matches?.at(-1)?.route.handle as { meta?: { Skeleton?: unknown } };

      // A generic surface skeleton here swapped to DeviceManager's own card
      // skeleton once the chunk loaded — two different skeletons on reload.
      expect(matches?.at(-1)?.route.path).toBe('devices');
      expect(handle.meta?.Skeleton).toBe(DevicesPageSkeleton);
    },
  );

  it.each(mainAreaVariants)(
    '%s registers workspace OAuth app list and detail routes',
    (_, factory) => {
      const routes = createMainAreaRoutes(factory);
      const listMatches = matchRoutes(routes, '/acme/settings/oauth-apps');
      const detailMatches = matchRoutes(routes, '/acme/settings/oauth-apps/client-1');

      expect(listMatches?.at(-1)?.route.path).toBe('oauth-apps');
      expect(detailMatches?.at(-1)?.route.path).toBe('oauth-apps/:sub');
      expect(detailMatches?.at(-1)?.params).toMatchObject({
        sub: 'client-1',
        workspaceSlug: 'acme',
      });
    },
  );

  it.each(mainAreaVariants)(
    '%s keeps serving the creator agent surface on /agent/:aid',
    (_, factory) => {
      const matches = matchRoutes(createMainAreaRoutes(factory), '/agent/agt_1');

      expect(matches?.some((match) => match.route.path === ':aid')).toBe(true);
      expect(matches?.at(-1)?.params).toMatchObject({ aid: 'agt_1' });
    },
  );

  it.each([
    ['Web', webDesktopRoutes],
    ['Electron', electronDesktopRoutes],
  ])('%s leaves the agent-share visitor surface to the business routes', (_, routes) => {
    // The open-source tree no longer defines `/a/*`; a deployment that offers
    // agent sharing contributes it through the business slot, so the path
    // falls through to not-found here.
    expect(matchRoutes(routes, '/a/my-bot')?.at(-1)?.route.path).toBe('*');
  });

  it('keeps business resource and task routes in the shared definition', async () => {
    const [sharedSource, , , , , , resourceSource, agentPageSource] = await readRouterSources();

    expect(sharedSource).toContain('resourceRoute,');
    expect(resourceSource).toContain('...BusinessResourceRoutes');
    expect(sharedSource).toContain("import('@/routes/(main)/(task-workspace)/_layout')");
    expect(sharedSource).toContain('...agentPageChildren,');
    expect(agentPageSource).toContain("import('@/routes/(main)/agent/task/[taskId]')");
    expect(sharedSource).not.toContain("import('@/routes/(main)/task-workspace/_layout')");
    expect(sharedSource).not.toContain("import('@/routes/(main)/tasks/_layout')");
    expect(sharedSource).not.toContain("import('@/routes/(main)/task/_layout')");
  });
});

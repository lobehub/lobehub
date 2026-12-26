import { BrainCircuit, Scale } from 'lucide-react';
import type { RouteObject } from 'react-router';

import MemorySkeleton from '@/components/Skeleton/Memory';
import MemoryContextsSkeleton from '@/components/Skeleton/MemoryContexts';
import MemoryListSkeleton, { MemoryIdentitiesSkeleton } from '@/components/Skeleton/MemoryList';
import MemoryRulesSkeleton from '@/components/Skeleton/MemoryRules';
import { activityListLoader } from '@/spa/router/activityListLoader';
import { memoryRulesLoader } from '@/spa/router/expertiseLoaders';
import { identitiesListLoader } from '@/spa/router/identitiesListLoader';
import { LegacyMemoryRedirect } from '@/spa/router/legacyPathRedirect';
import { preferenceListLoader } from '@/spa/router/preferenceListLoader';
import { routeMeta } from '@/spa/router/routeMeta';
import { dynamicElement } from '@/utils/router';

/**
 * Memory sections at `/memory/<section>`, on desktop (with the section sidebar)
 * and on mobile (`mobileWorkspaceRoutes.tsx`, full screen).
 */
export const memoryChildren: RouteObject[] = [
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/(home)'),
      'Desktop > Memory > Home',
      { preloadId: 'memory' },
    ),
    handle: {
      meta: routeMeta({
        icon: BrainCircuit,
        Skeleton: MemorySkeleton,
        titleKey: 'navigation.memory',
      }),
    },
    index: true,
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/identities'),
      'Desktop > Memory > Identities',
    ),
    handle: {
      meta: routeMeta({
        icon: BrainCircuit,
        Skeleton: MemoryIdentitiesSkeleton,
        titleKey: 'navigation.memoryIdentities',
      }),
    },
    // Seed the persisted identity list before the page paints, so a cold
    // start shows the local copy instead of a loading state.
    loader: identitiesListLoader,
    path: 'identities',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/contexts'),
      'Desktop > Memory > Contexts',
    ),
    handle: {
      meta: routeMeta({
        icon: BrainCircuit,
        // The list column and open page the contexts load into; no header.
        Skeleton: MemoryContextsSkeleton,
        titleKey: 'navigation.memoryContexts',
      }),
    },
    path: 'contexts',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/preferences'),
      'Desktop > Memory > Preferences',
    ),
    handle: {
      meta: routeMeta({
        icon: BrainCircuit,
        Skeleton: MemoryListSkeleton,
        titleKey: 'navigation.memoryPreferences',
      }),
    },
    loader: preferenceListLoader,
    path: 'preferences',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/rules'),
      'Desktop > Memory > Rules',
    ),
    handle: {
      // Same icon the memory sidebar uses, so a desktop tab and the nav item agree.
      meta: routeMeta({
        icon: Scale,
        Skeleton: MemoryRulesSkeleton,
        titleKey: 'navigation.memoryRules',
      }),
    },
    loader: memoryRulesLoader,
    path: 'rules',
  },
  {
    element: dynamicElement(
      () => import('@/routes/(main)/memory/activities'),
      'Desktop > Memory > Activities',
    ),
    handle: {
      meta: routeMeta({
        icon: BrainCircuit,
        Skeleton: MemoryListSkeleton,
        titleKey: 'navigation.memory',
      }),
    },
    // Seed the persisted head page before the page paints (see `activityListLoader`).
    loader: activityListLoader,
    path: 'activities',
  },
];

/** The memory home's segment in the retired `/settings/memory/<section>` URLs. */
const MEMORY_OVERVIEW_SEGMENT = 'overview';

/**
 * Settings keeps only the memory settings form, at `/settings/memory`. The
 * sections it used to list there forward to the memory pages, query included.
 */
export const settingsMemoryRedirects: RouteObject[] = memoryChildren.map((route) => ({
  element: <LegacyMemoryRedirect to={route.index ? '/memory' : `/memory/${route.path}`} />,
  handle: route.handle,
  path: `memory/${route.index ? MEMORY_OVERVIEW_SEGMENT : route.path}`,
}));

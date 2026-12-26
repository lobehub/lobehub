import { SkillsIcon } from '@lobehub/ui/icons';
import { CloudIcon } from 'lucide-react';
import { lazy } from 'react';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';

/** A folder's name is already in the address. */
const LocalSkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  usePublishDynamicRouteMeta({ title: params.name }, onResolve);
  return null;
};

export const librarySkillRouteMeta = routeMeta({
  // Lazy: routes are in the first screen's bundle, and the tool store is not.
  DynamicMeta: lazy(() => import('./LibrarySkillDynamicMeta')),
  icon: SkillsIcon,
  titleKey: 'navigation.skills',
});

export const skillSyncRouteMeta = routeMeta({
  icon: CloudIcon,
  titleKey: 'navigation.skillSync',
});

export const localSkillRouteMeta = routeMeta({
  DynamicMeta: LocalSkillDynamicMeta,
  icon: SkillsIcon,
  titleKey: 'navigation.skills',
});

import { FrameIcon } from 'lucide-react';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';

import { useArtboard } from '../data/useArtboard';
import ArtboardPageSkeleton from './PageSkeleton';

/** Titles an artboard page's tab, Recent Pages and pins by the board's own title. */
const ArtboardDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const { data } = useArtboard(params.id);
  usePublishDynamicRouteMeta({ title: data?.artboard.title }, onResolve);
  return null;
};

export const artboardPageRouteMeta = routeMeta({
  DynamicMeta: ArtboardDynamicMeta,
  icon: FrameIcon,
  Skeleton: ArtboardPageSkeleton,
  titleKey: 'navigation.resourceArtboards',
});

import { SkillsIcon } from '@lobehub/ui/icons';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';
import { useToolStore } from '@/store/tool';

/** Titles a library skill's tab, Recent Pages and pins by its own name. */
const LibrarySkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const { data } = useToolStore((s) => s.useFetchAgentSkillDetail)(params.id);
  usePublishDynamicRouteMeta({ title: data?.skillDetail?.name }, onResolve);
  return null;
};

/** A folder's name is already in the address. */
const LocalSkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  usePublishDynamicRouteMeta({ title: params.name }, onResolve);
  return null;
};

export const librarySkillRouteMeta = routeMeta({
  DynamicMeta: LibrarySkillDynamicMeta,
  icon: SkillsIcon,
  titleKey: 'navigation.skills',
});

export const localSkillRouteMeta = routeMeta({
  DynamicMeta: LocalSkillDynamicMeta,
  icon: SkillsIcon,
  titleKey: 'navigation.skills',
});

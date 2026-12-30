import { SkillsIcon } from '@lobehub/ui/icons';

import { usePublishDynamicRouteMeta } from '@/features/RouteMeta/usePublishDynamicRouteMeta';
import type { DynamicRouteMetaProps } from '@/spa/router/routeMeta';
import { routeMeta } from '@/spa/router/routeMeta';

import { useLocateSkill } from './useLocateSkill';

/** Titles a skill page's tab, Recent Pages and pins by the skill's own name. */
const SkillDynamicMeta = ({ onResolve, params }: DynamicRouteMetaProps) => {
  const { data } = useLocateSkill(params.id);
  usePublishDynamicRouteMeta({ title: data?.title || data?.name }, onResolve);
  return null;
};

export const skillPageRouteMeta = routeMeta({
  DynamicMeta: SkillDynamicMeta,
  icon: SkillsIcon,
  titleKey: 'navigation.skills',
});
